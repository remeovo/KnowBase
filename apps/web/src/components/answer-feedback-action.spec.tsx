// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { answerFeedbackApi, type AnswerCitation } from '@/lib/api';
import { AnswerFeedbackAction } from './answer-feedback-action';

vi.mock('@/lib/api', () => ({ answerFeedbackApi: { create: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('reports the selected citation with the original answer receipt', async () => {
  const citation: AnswerCitation = {
    sourceId: 'S2',
    documentId: 'doc',
    title: '制度',
    sourceType: 'semantic',
    score: 1,
  };
  vi.mocked(answerFeedbackApi.create).mockResolvedValue({ id: 'report' });
  render(
    <AnswerFeedbackAction
      citation={citation}
      result={{
        status: 'answered',
        question: '原问题',
        answer: '旧答案',
        citations: [citation],
        contexts: [],
        feedbackReceipt: 'answer-ticket',
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '反馈引用 S2 不符' }));
  fireEvent.change(screen.getByLabelText('问题说明'), {
    target: { value: '应引用新版制度' },
  });
  fireEvent.click(screen.getByRole('button', { name: '提交反馈' }));
  expect(await screen.findByText('[S2] 已反馈')).toBeDefined();
  expect(answerFeedbackApi.create).toHaveBeenCalledWith({
    receipt: 'answer-ticket',
    question: '原问题',
    category: 'citation_wrong',
    sourceId: 'S2',
    note: '应引用新版制度',
  });
});
