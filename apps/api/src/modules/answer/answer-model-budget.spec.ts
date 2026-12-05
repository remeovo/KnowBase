import { describe, expect, it, vi } from 'vitest';
import { invokeWithModelRecovery } from './model-transport';
import { runWithAnswerDeadline } from './answer-execution';
import { AnswerFailure } from './answer-failure';

describe('per-answer model budget at actual invocation', () => {
  it('stops a seventh request and keeps the budget local to each request', async () => {
    const invoke = vi.fn(async () => 'ok');
    await runWithAnswerDeadline(async () => {
      for (let i = 0; i < 6; i++)
        await invokeWithModelRecovery(invoke, 'fixture', 'small');
      await expect(
        invokeWithModelRecovery(invoke, 'fixture', 'small'),
      ).rejects.toMatchObject({ code: 'ANSWER_BUDGET_EXCEEDED' });
    });
    expect(invoke).toHaveBeenCalledTimes(6);
    await runWithAnswerDeadline(() =>
      invokeWithModelRecovery(invoke, 'fixture', 'small'),
    );
    expect(invoke).toHaveBeenCalledTimes(7);
  });
  it('reserves complete input and maximum output before sending and never refunds unknown usage', async () => {
    const invoke = vi.fn(async () => 'ok');
    await runWithAnswerDeadline(async (execution) => {
      for (let i = 0; i < 3; i++)
        await invokeWithModelRecovery(
          invoke,
          'fixture',
          'x'.repeat(26000),
        );
      expect(execution.reservedModelTokens).toBeGreaterThan(90000);
      await expect(
        invokeWithModelRecovery(invoke, 'fixture', 'x'.repeat(26000)),
      ).rejects.toMatchObject({ code: 'ANSWER_BUDGET_EXCEEDED' });
    });
    expect(invoke).toHaveBeenCalledTimes(3);
  });
  it('counts transport recovery in the same six calls', async () => {
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(
        new AnswerFailure('MODEL_UNAVAILABLE', 'hidden', 0, true),
      )
      .mockResolvedValue('ok');
    await runWithAnswerDeadline(async () => {
      for (let i = 0; i < 5; i++)
        await invokeWithModelRecovery(invoke, 'fixture', 'small');
      await expect(
        invokeWithModelRecovery(invoke, 'fixture', 'small'),
      ).rejects.toMatchObject({ code: 'ANSWER_BUDGET_EXCEEDED' });
    });
    expect(invoke).toHaveBeenCalledTimes(6);
  });
});

it('enforces the full decision graph shared ten-call budget including planning and review', async () => {
  const invoke = vi.fn(async () => 'ok');
  await runWithAnswerDeadline(async (execution) => {
    execution.modelCallLimit = 10;
    execution.reservedTokenLimit = 150000;
    for (let i = 0; i < 10; i++)
      await invokeWithModelRecovery(invoke, 'fixture', 'small');
    await expect(
      invokeWithModelRecovery(invoke, 'fixture', 'small'),
    ).rejects.toMatchObject({ code: 'ANSWER_BUDGET_EXCEEDED' });
  });
  expect(invoke).toHaveBeenCalledTimes(10);
});
