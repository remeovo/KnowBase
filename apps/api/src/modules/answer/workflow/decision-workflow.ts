import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { checkAnswerDeadline } from '../answer-execution';
import {
  emitAnswerTelemetry,
  safeErrorCode,
} from '../../observability/answer-telemetry';
export type DecisionAction =
  | 'analyze'
  | 'retrieve'
  | 'context'
  | 'authorize'
  | 'assess'
  | 'generate'
  | 'review'
  | 'refine'
  | 'complete'
  | 'cite'
  | 'publish';
export type EvidenceRoute = 'generate' | 'refine' | 'finish';
export type ReviewRoute = 'finish' | 'refine' | 'complete';
export interface DecisionActions {
  analyze(): Promise<boolean>;
  retrieve(): Promise<void>;
  context(): Promise<void>;
  authorize(): Promise<void>;
  assess(): Promise<EvidenceRoute>;
  generate(): Promise<void>;
  review(): Promise<ReviewRoute>;
  refine(): Promise<boolean | 'generate'>;
  complete(): Promise<void>;
  cite(): Promise<void>;
  publish(): Promise<void>;
}
export async function runDecisionWorkflow(
  actions: DecisionActions,
  signal?: AbortSignal,
) {
  const state = Annotation.Root({
    rounds: Annotation<number>({
      reducer: (a, b) => a + b,
      default: () => 0,
    }),
    refinementAttempted: Annotation<boolean>({
      reducer: (attempted, next) => attempted || next,
      default: () => false,
    }),
    completions: Annotation<number>({
      reducer: (a, b) => a + b,
      default: () => 0,
    }),
    route: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  });
  const step = async <T>(name: DecisionAction, work: () => Promise<T>) => {
    try {
      signal?.throwIfAborted();
      checkAnswerDeadline();
      const result = await work();
      signal?.throwIfAborted();
      checkAnswerDeadline();
      emitAnswerTelemetry({
        event: 'rag.answer.workflow',
        node: name,
        outcome: 'completed',
      });
      return result;
    } catch (error) {
      emitAnswerTelemetry({
        event: 'rag.answer.workflow',
        node: name,
        outcome: signal?.aborted ? 'interrupted' : 'error',
        errorCode: safeErrorCode(error),
      });
      throw error;
    }
  };
  const graph = new StateGraph(state)
    .addNode('analyze', async () => ({
      route: (await step('analyze', () => actions.analyze()))
        ? 'retrieve'
        : 'finish',
    }))
    .addNode('retrieve', async () => {
      await step('retrieve', () => actions.retrieve());
      return { rounds: 1 };
    })
    .addNode('context', async () => {
      await step('context', () => actions.context());
      return {};
    })
    .addNode('authorize', async () => {
      await step('authorize', () => actions.authorize());
      return {};
    })
    .addNode('assess', async () => ({
      route: await step('assess', () => actions.assess()),
    }))
    .addNode('generate', async () => {
      await step('generate', () => actions.generate());
      return {};
    })
    .addNode('review', async () => ({
      route: await step('review', () => actions.review()),
    }))
    .addNode('refine', async () => {
      const next = await step('refine', () => actions.refine());
      return {
        refinementAttempted: true,
        route: next === 'generate' ? 'generate' : next ? 'retrieve' : 'finish',
      };
    })
    .addNode('complete', async () => {
      await step('complete', () => actions.complete());
      return { completions: 1 };
    })
    .addNode('cite', async () => {
      await step('cite', () => actions.cite());
      return {};
    })
    .addNode('publish', async () => {
      await step('publish', () => actions.publish());
      return {};
    })
    .addEdge(START, 'analyze')
    .addConditionalEdges(
      'analyze',
      (s) => (s.route === 'retrieve' ? 'retrieve' : 'cite'),
      ['retrieve', 'cite'],
    )
    .addEdge('retrieve', 'context')
    .addEdge('context', 'authorize')
    .addEdge('authorize', 'assess')
    .addConditionalEdges(
      'assess',
      (s) =>
        s.route === 'generate'
          ? 'generate'
          : s.route === 'refine' && !s.refinementAttempted && s.rounds < 2
            ? 'refine'
            : 'cite',
      ['generate', 'refine', 'cite'],
    )
    .addEdge('generate', 'review')
    .addConditionalEdges(
      'review',
      (s) =>
        s.route === 'complete' && s.completions < 1
          ? 'complete'
          : s.route === 'refine' && !s.refinementAttempted && s.rounds < 2
            ? 'refine'
            : 'cite',
      ['complete', 'refine', 'cite'],
    )
    .addConditionalEdges(
      'refine',
      (s) =>
        s.route === 'retrieve'
          ? 'retrieve'
          : s.route === 'generate'
            ? 'generate'
            : 'cite',
      ['retrieve', 'generate', 'cite'],
    )
    .addEdge('complete', 'review')
    .addEdge('cite', 'publish')
    .addEdge('publish', END)
    .compile();
  await graph.invoke({}, { signal, recursionLimit: 24 });
}
