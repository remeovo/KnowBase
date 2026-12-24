// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { answerFeedbackApi } from '@/lib/api';
import { httpError } from '@/lib/api-error';
import { AnswerRegressionAction } from './answer-regression-action';

vi.mock('@/lib/api', () => ({
  answerFeedbackApi: { addRegressionCase: vi.fn() },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('adds the original question with one click and suppresses repeated submissions', async () => {
  const save = vi.mocked(answerFeedbackApi.addRegressionCase);
  save.mockResolvedValue({ id: 'regression-case' });
  render(
    <AnswerRegressionAction question="原问题" receipt="answer-ticket" />,
  );
  const button = screen.getByRole('button', { name: '加入回归用例' });
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText('已加入回归用例');
  expect(save).toHaveBeenCalledExactlyOnceWith({
    question: '原问题',
    receipt: 'answer-ticket',
  });
});

it('allows the user to retry a failed addition', async () => {
  const save = vi.mocked(answerFeedbackApi.addRegressionCase);
  save.mockRejectedValueOnce(httpError(503, {}));
  save.mockResolvedValueOnce({ id: 'regression-case' });
  render(
    <AnswerRegressionAction question="原问题" receipt="answer-ticket" />,
  );
  fireEvent.click(screen.getByRole('button', { name: '加入回归用例' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    '无法加入回归用例',
  );
  expect(screen.queryByText('已加入回归用例')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '加入回归用例' }));
  await screen.findByText('已加入回归用例');
  expect(screen.queryByRole('alert')).toBeNull();
});
