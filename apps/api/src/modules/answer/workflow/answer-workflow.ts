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
): Promise<void> {
  const state = Annotation.Root({
    completed: Annotation<string[]>({
      reducer: (a, b) => a.concat(b),
      default: () => [],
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
        return { completed: [step] };
      },
    ]);
  }
  // The finite graph cannot invent tools or loops. Nodes are registered above.
  const graph = new StateGraph(state)
    .addSequence(nodes)
    .addEdge(START, ANSWER_WORKFLOW_STEPS[0])
    .addEdge('publish', END)
    .compile();
  const result = await graph.invoke(
    { completed: [] },
    { signal, recursionLimit: ANSWER_WORKFLOW_STEPS.length + 2 },
  );
  if (result.completed.join(',') !== ANSWER_WORKFLOW_STEPS.join(','))
    throw new Error('Incomplete answer workflow execution');
}
