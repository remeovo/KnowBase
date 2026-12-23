import { describe, expect, it, vi } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import { AnswerFeedbackReceiptService } from './answer-feedback-receipt.service';
import type { AnswerResult } from '../answer/answer.service';

const jwt = new JwtService({ secret: 'fixture-secret-local-test-only' });
const receipts = new AnswerFeedbackReceiptService(jwt);
const answer: AnswerResult = {
  status: 'answered',
  question: 'original question',
  answer: 'private answer',
  contexts: [],
  citations: [
    {
      sourceId: 'S1',
      documentId: 'doc',
      sourceReference: {
        version: 2,
        contentId: 'content',
        generation: 'gen',
        chunkIndex: 0,
      },
      title: 'private title',
      score: 1,
      sourceType: 'semantic',
      quotes: ['private quote'],
    },
  ],
};

describe('answer feedback receipts', () => {
  it('binds the original request without recording answer or source text', () => {
    const token = receipts.issue('user', 'request', 3, answer);
    const record = receipts.read(token, 'user', ' original question ');
    expect(record).toMatchObject({
      requestId: 'request',
      topK: 3,
      sources: [{ sourceId: 'S1', sourceReference: { version: 2 } }],
    });
    expect(JSON.stringify(record)).not.toMatch(
      /original question|private answer|private title|private quote/,
    );
    expect(() =>
      receipts.read(token, 'another-user', answer.question),
    ).toThrow();
    expect(() => receipts.read(token, 'user', 'changed question')).toThrow();
    expect(() =>
      receipts.read(jwt.sign({ sub: 'user' }), 'user', answer.question),
    ).toThrow();
  });

  it('enforces expiry and omits references to graph paths', () => {
    vi.useFakeTimers();
    try {
      const graph = {
        ...answer,
        citations: [{ ...answer.citations[0], sourceType: 'graph' as const }],
      };
      const token = receipts.issue('user', 'request', 3, graph);
      expect(receipts.read(token, 'user', answer.question).sources).toEqual([]);
      vi.advanceTimersByTime(8 * 60 * 60 * 1000);
      expect(() => receipts.read(token, 'user', answer.question)).toThrow(
        /expired/,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
