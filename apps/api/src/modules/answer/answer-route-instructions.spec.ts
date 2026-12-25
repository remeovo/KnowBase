import { expect, it } from 'vitest';
import { AnswerPromptService } from './answer-prompt.service';
import { source } from './answer.fixture';

it('explains how to cite a path only when graph generation dependencies are present', () => {
  const prompt = new AnswerPromptService();
  const original = source('route', 'Route: data');
  expect(prompt.build('Question', [original])).not.toContain('稳定ID');
  expect(
    prompt.build('Question', [
      {
        ...original,
        directedRouteQuotes: ['Route: data'],
      },
    ]),
  ).toContain('联合引用每一跳完整的 Route 原句');
});
