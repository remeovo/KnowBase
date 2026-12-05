import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_WORKFLOW_STEPS,
  AnswerWorkflowActions,
  runAnswerWorkflow,
} from './answer-workflow';
import {
  AnswerTelemetry,
  withAnswerTelemetry,
} from '../../observability/answer-telemetry';
import { AnswerFailure } from '../answer-failure';
import { runWithAnswerDeadline } from '../answer-execution';
function fixture() {
  const order: string[] = [];
  const actions = Object.fromEntries(
    ANSWER_WORKFLOW_STEPS.map((step) => [
      step,
      vi.fn(async () => {
        order.push(step);
      }),
    ]),
  ) as AnswerWorkflowActions;
  return { order, actions };
}
describe('production LangGraph fixed answer workflow', () => {
  it('runs each existing business step exactly once in order and logs only safe node labels', async () => {
    const { actions, order } = fixture();
    const logs: any[] = [];
    await withAnswerTelemetry(new AnswerTelemetry((e) => logs.push(e)), () =>
      runAnswerWorkflow(actions),
    );
    expect(order).toEqual(ANSWER_WORKFLOW_STEPS);
    expect(
      logs.filter((e) => e.event === 'rag.answer.workflow').map((e) => e.node),
    ).toEqual(ANSWER_WORKFLOW_STEPS);
    expect(JSON.stringify(logs)).not.toContain('pageContent');
  });
  it.each(ANSWER_WORKFLOW_STEPS)(
    'preserves %s failures and never advances or retries after failure',
    async (step) => {
      const { actions, order } = fixture();
      const error = new AnswerFailure('ANSWER_SOURCE_CHANGED', 'revoked');
      actions[step] = vi.fn(async () => {
        throw error;
      });
      const logs: any[] = [];
      await expect(
        withAnswerTelemetry(new AnswerTelemetry((e) => logs.push(e)), () =>
          runAnswerWorkflow(actions),
        ),
      ).rejects.toBe(error);
      expect(
        logs.findLast((e) => e.event === 'rag.answer.workflow'),
      ).toMatchObject({
        node: step,
        outcome: 'error',
        errorCode: 'ANSWER_SOURCE_CHANGED',
      });
      expect(JSON.stringify(logs)).not.toContain('revoked');
      expect(order).toEqual(
        ANSWER_WORKFLOW_STEPS.slice(0, ANSWER_WORKFLOW_STEPS.indexOf(step)),
      );
      expect(actions[step]).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects invalid actions before running any step', async () => {
    const { actions, order } = fixture();
    delete (actions as any).context;
    await expect(runAnswerWorkflow(actions)).rejects.toThrow('Incomplete');
    expect(order).toEqual([]);
  });
  it('cancels before execution and after a pending step without publishing late evidence', async () => {
    const first = fixture();
    await expect(
      runAnswerWorkflow(first.actions, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(first.order).toEqual([]);
    const second = fixture(),
      controller = new AbortController();
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      second.actions.context = async () => {
        resolve();
        await new Promise<void>((r) => {
          release = r;
        });
      };
    });
    const pending = runWithAnswerDeadline(
      () => runAnswerWorkflow(second.actions, controller.signal),
      controller.signal,
    );
    const rejected = expect(pending).rejects.toMatchObject({
      code: 'ANSWER_CANCELLED',
    });
    await started;
    controller.abort();
    await rejected;
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(second.actions.publish).not.toHaveBeenCalled();
  });
  it('isolates concurrent requests and does not checkpoint evidence or callback state', async () => {
    const a = fixture(),
      b = fixture();
    await Promise.all([
      runAnswerWorkflow(a.actions),
      runAnswerWorkflow(b.actions),
    ]);
    expect(a.order).toEqual(ANSWER_WORKFLOW_STEPS);
    expect(b.order).toEqual(ANSWER_WORKFLOW_STEPS);
    expect(a.actions.retrieve).toHaveBeenCalledTimes(1);
    expect(b.actions.retrieve).toHaveBeenCalledTimes(1);
  });
});
