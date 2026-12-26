import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { AnswerRequestBudgetService } from './answer-request-budget.service';

it('admits only requests for which PostgreSQL reserves a slot', async () => {
  const query = vi
    .fn()
    .mockResolvedValueOnce([{ requests: 1 }])
    .mockResolvedValueOnce([]);
  const budget = new AnswerRequestBudgetService(
    { query } as unknown as DataSource,
    new ConfigService({ ANSWER_DAILY_REQUESTS_PER_USER: '1' }),
  );
  await expect(budget.reserve('user', 'workspace')).resolves.toBeUndefined();
  await expect(budget.reserve('user', 'workspace')).rejects.toMatchObject({
    status: 429,
    response: { code: 'ANSWER_DAILY_LIMIT' },
  });
  expect(query).toHaveBeenLastCalledWith(
    expect.stringContaining('ON CONFLICT'),
    ['user', 1],
  );
});

it('uses a transaction and reports the limit that rejected the request', async () => {
  const query = vi
    .fn()
    .mockResolvedValueOnce([{ requests: 1 }])
    .mockResolvedValueOnce([]);
  const transaction = vi.fn((run) => run({ query }));
  const budget = new AnswerRequestBudgetService(
    { transaction } as unknown as DataSource,
    new ConfigService({ ANSWER_DAILY_REQUESTS_PER_WORKSPACE: '3' }),
  );
  await expect(budget.reserve('user', 'workspace')).rejects.toMatchObject({
    status: 429,
    response: { code: 'WORKSPACE_ANSWER_DAILY_LIMIT' },
  });
  expect(transaction).toHaveBeenCalledOnce();
  expect(query).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining('kh_answer_request_budget'),
    ['user', 120],
  );
  expect(query).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining('kh_workspace_answer_budget'),
    ['workspace', 3],
  );
});
