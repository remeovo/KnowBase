import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  runDecisionWorkflow,
  DecisionActions,
  DecisionAction,
} from './decision-workflow';
import { runWithAnswerDeadline } from '../answer-execution';
import { AnswerFailure } from '../answer-failure';
function fixture() {
  const order: string[] = [];
  const record = (name: string) => {
    order.push(name);
  };
  const actions: DecisionActions = {
    analyze: vi.fn(async () => {
      record('analyze');
      return true;
    }),
    retrieve: vi.fn(async () => record('retrieve')),
    context: vi.fn(async () => record('context')),
    authorize: vi.fn(async () => record('authorize')),
    assess: vi.fn(async () => {
      record('assess');
      return 'generate';
    }),
    generate: vi.fn(async () => record('generate')),
    review: vi.fn(async () => {
      record('review');
      return 'finish';
    }),
    refine: vi.fn(async () => {
      record('refine');
      return true;
    }),
    complete: vi.fn(async () => record('complete')),
    cite: vi.fn(async () => record('cite')),
    publish: vi.fn(async () => record('publish')),
  };
  return { order, actions };
}
afterEach(() => vi.useRealTimers());
describe('decision graph hard transitions', () => {
  it('stops after two retrievals despite model repeatedly requesting refinement', async () => {
    const { actions } = fixture();
    (actions.assess as any).mockResolvedValue('refine');
    await runDecisionWorkflow(actions);
    expect(actions.retrieve).toHaveBeenCalledTimes(2);
    expect(actions.refine).toHaveBeenCalledOnce();
    expect(actions.publish).toHaveBeenCalledOnce();
    expect(actions.generate).not.toHaveBeenCalled();
  });
  it('allows one answer completion and cannot loop reviewing forever', async () => {
    const { actions } = fixture();
    (actions.review as any).mockResolvedValue('complete');
    await runDecisionWorkflow(actions);
    expect(actions.complete).toHaveBeenCalledOnce();
    expect(actions.review).toHaveBeenCalledTimes(2);
    expect(actions.retrieve).toHaveBeenCalledOnce();
    expect(actions.publish).toHaveBeenCalledOnce();
  });
  it('goes directly to a partial generation when no useful query exists', async () => {
    const { actions } = fixture();
    (actions.assess as any).mockResolvedValue('refine');
    vi.mocked(actions.refine).mockResolvedValue('generate');
    vi.mocked(actions.review).mockResolvedValue('refine');
    await runDecisionWorkflow(actions);
    expect(actions.retrieve).toHaveBeenCalledOnce();
    expect(actions.refine).toHaveBeenCalledOnce();
    expect(actions.generate).toHaveBeenCalledOnce();
    expect(actions.publish).toHaveBeenCalledOnce();
  });
  it.each([
    'analyze',
    'retrieve',
    'context',
    'authorize',
    'assess',
    'generate',
    'review',
    'cite',
    'publish',
  ] as DecisionAction[])(
    'preserves %s failure and never retries a node',
    async (step) => {
      const { actions } = fixture();
      const error = new AnswerFailure('MODEL_INVALID_RESPONSE', 'private');
      (actions[step] as any).mockRejectedValue(error);
      await expect(runDecisionWorkflow(actions)).rejects.toBe(error);
      expect(actions[step]).toHaveBeenCalledOnce();
      if (step !== 'publish') expect(actions.publish).not.toHaveBeenCalled();
    },
  );
  it('uses the original whole-answer deadline during evidence assessment', async () => {
    vi.useFakeTimers();
    const { actions } = fixture();
    let release!: () => void;
    let start!: () => void;
    const started = new Promise<void>((r) => (start = r));
    (actions.assess as any).mockImplementation(
      () =>
        new Promise<void>((r) => {
          release = r;
          start();
        }),
    );
    const checked = expect(
      runWithAnswerDeadline((e) => runDecisionWorkflow(actions, e.signal)),
    ).rejects.toMatchObject({ code: 'ANSWER_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(1);
    await started;
    await vi.advanceTimersByTimeAsync(45000);
    await checked;
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(actions.generate).not.toHaveBeenCalled();
    expect(actions.publish).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
