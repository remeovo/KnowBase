import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { checkAnswerDeadline } from '../answer-execution';
import {
  emitAnswerTelemetry,
  safeErrorCode,
} from '../../observability/answer-telemetry';

export const ANSWER_WORKFLOW_STEPS = [
  'retrieve',
  'context',
  'authorize',
  'generate',
  'cite',
  'publish',
] as const;
export type AnswerWorkflowStep = (typeof ANSWER_WORKFLOW_STEPS)[number];
export type AnswerWorkflowActions = Record<
  AnswerWorkflowStep,
  () => Promise<void> | void
>;

// Request closures own evidence and the publication lease. Graph state holds only
// completed step labels; nothing is checkpointed or shared across users.
export async function runAnswerWorkflow(
  actions: AnswerWorkflowActions,
  signal?: AbortSignal,
  refinement?: { eligible(): boolean; refine(): Promise<boolean> },
): Promise<void> {
  const state = Annotation.Root({
    completed: Annotation<string[]>({
      reducer: (a, b) => a.concat(b),
      default: () => [],
    }),
    rounds: Annotation<number>({
      reducer: (a, b) => a + b,
      default: () => 0,
    }),
    retry: Annotation<boolean>({
      reducer: (_, b) => b,
      default: () => false,
    }),
  });
  const nodes: Array<
    [AnswerWorkflowStep, () => Promise<{ completed: string[] }>]
  > = [];
  for (const step of ANSWER_WORKFLOW_STEPS) {
    if (typeof actions[step] !== 'function')
      throw new Error('Incomplete answer workflow actions');
    nodes.push([
      step,
      async () => {
        try {
          signal?.throwIfAborted();
          checkAnswerDeadline();
          await actions[step]();
          signal?.throwIfAborted();
          checkAnswerDeadline();
          emitAnswerTelemetry({
            event: 'rag.answer.workflow',
            node: step,
            outcome: 'completed',
          });
        } catch (error) {
          emitAnswerTelemetry({
            event: 'rag.answer.workflow',
            node: step,
            outcome: signal?.aborted ? 'interrupted' : 'error',
            errorCode: safeErrorCode(error),
          });
          throw error;
        }
        return {
          completed: [step],
          ...(step === 'retrieve' ? { rounds: 1 } : {}),
        };
      },
    ]);
  }
  // The only loop edge is gated by the two-round counter, not model output.
  const flow = new StateGraph(state)
    .addNode(nodes)
    .addNode('refine', async () => {
      try {
        signal?.throwIfAborted();
        checkAnswerDeadline();
        const retry = await refinement!.refine();
        signal?.throwIfAborted();
        checkAnswerDeadline();
        emitAnswerTelemetry({
          event: 'rag.answer.workflow',
          node: 'refine',
          outcome: 'completed',
        });
        return { retry };
      } catch (error) {
        emitAnswerTelemetry({
          event: 'rag.answer.workflow',
          node: 'refine',
          outcome: signal?.aborted ? 'interrupted' : 'error',
          errorCode: safeErrorCode(error),
        });
        throw error;
      }
    })
    .addEdge(START, ANSWER_WORKFLOW_STEPS[0])
    .addEdge('retrieve', 'context')
    .addEdge('context', 'authorize')
    .addEdge('authorize', 'generate')
    .addConditionalEdges(
      'generate',
      (s) => (s.rounds < 2 && refinement?.eligible() ? 'refine' : 'cite'),
      ['refine', 'cite'],
    )
    .addConditionalEdges(
      'refine',
      (s) => (s.retry ? 'retrieve' : 'cite'),
      ['retrieve', 'cite'],
    )
    .addEdge('cite', 'publish')
    .addEdge('publish', END)
    .compile();
  const result = await flow.invoke(
    { completed: [] },
    { signal, recursionLimit: 16 },
  );
  const expected =
    result.rounds === 2
      ? [...ANSWER_WORKFLOW_STEPS.slice(0, 4), ...ANSWER_WORKFLOW_STEPS]
      : ANSWER_WORKFLOW_STEPS;
  if (result.completed.join(',') !== expected.join(','))
    throw new Error('Incomplete answer workflow execution');
}
