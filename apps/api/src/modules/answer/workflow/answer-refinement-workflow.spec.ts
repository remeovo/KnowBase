import { describe, expect, it, vi } from 'vitest';
import {
  runAnswerWorkflow,
  ANSWER_WORKFLOW_STEPS,
  AnswerWorkflowActions,
} from './answer-workflow';
import { AnswerFailure } from '../answer-failure';
import { runWithAnswerDeadline } from '../answer-execution';

function fixture() {
  const order: string[] = [];
  const actions = Object.fromEntries(
    ANSWER_WORKFLOW_STEPS.map((s) => [
      s,
      vi.fn(() => {
        order.push(s);
      }),
    ]),
  ) as AnswerWorkflowActions;
  const refinement = {
    eligible: vi.fn(() => true),
    refine: vi.fn(async () => true),
  };
  return { order, actions, refinement };
}
describe('one additional retrieval round', () => {
  it('uses the graph loop once even if both answers remain insufficient', async () => {
    const { order, actions, refinement } = fixture();
    await runAnswerWorkflow(actions, undefined, refinement);
    expect(order).toEqual([
      ...ANSWER_WORKFLOW_STEPS.slice(0, 4),
      ...ANSWER_WORKFLOW_STEPS,
    ]);
    expect(refinement.refine).toHaveBeenCalledOnce();
    expect(actions.retrieve).toHaveBeenCalledTimes(2);
    expect(actions.publish).toHaveBeenCalledOnce();
  });
  it.each([false, true])(
    'never adds a retrieval for ineligible or absent plans (%s)',
    async (absent) => {
      const { order, actions, refinement } = fixture();
      if (absent) refinement.refine.mockResolvedValue(false);
      else refinement.eligible.mockReturnValue(false);
      await runAnswerWorkflow(actions, undefined, refinement);
      expect(order).toEqual(ANSWER_WORKFLOW_STEPS);
    },
  );
  it('propagates refinement and second retrieval failures without publishing', async () => {
    for (const step of ['refine', 'retrieve'] as const) {
      const { actions, refinement } = fixture();
      const failure = new AnswerFailure('MODEL_UNAVAILABLE', 'hidden');
      if (step === 'refine') refinement.refine.mockRejectedValue(failure);
      else
        (actions.retrieve as any)
          .mockImplementationOnce(() => {})
          .mockRejectedValueOnce(failure);
      await expect(
        runAnswerWorkflow(actions, undefined, refinement),
      ).rejects.toBe(failure);
      expect(actions.publish).not.toHaveBeenCalled();
    }
  });
  it('cancels during planning and does not retrieve on a late plan', async () => {
    const { actions, refinement } = fixture();
    const controller = new AbortController();
    let release!: (v: boolean) => void;
    let start!: () => void;
    const started = new Promise<void>((r) => (start = r));
    refinement.refine.mockImplementation(
      () =>
        new Promise<boolean>((r) => {
          release = r;
          start();
        }),
    );
    const check = expect(
      runWithAnswerDeadline(
        () => runAnswerWorkflow(actions, controller.signal, refinement),
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'ANSWER_CANCELLED' });
    await started;
    controller.abort();
    await check;
    release(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(actions.retrieve).toHaveBeenCalledTimes(1);
    expect(actions.publish).not.toHaveBeenCalled();
  });
});
