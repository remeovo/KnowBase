import { describe, it, expect } from 'vitest';
import { buildDecisionResult } from './answer-decision-result';
import { AnswerCitationService } from '../answer-citation.service';
import { source } from '../answer.fixture';
const base = {
  question: '材料',
  status: 'insufficient' as const,
  message: '缺证据',
  reason: 'no_evidence' as const,
  round: 1,
  plan: { query: '材料', clarification: null, requirements: ['材料'] },
  missing: ['材料'],
};
describe('decision response contract', () => {
  it('does not expose sources for non-answer statuses', () => {
    expect(
      buildDecisionResult(base, new AnswerCitationService()),
    ).toMatchObject({
      status: 'insufficient',
      answer: '缺证据',
      citations: [],
      contexts: [],
    });
  });
  it('refuses to serialize an answered status without locally validated claims', () => {
    expect(() =>
      buildDecisionResult(
        { ...base, status: 'answered' },
        new AnswerCitationService(),
      ),
    ).toThrow('validated claims');
  });
  it('keeps a graph source type and excerpt provenance when serializing checked partial claims', () => {
    const item = {
      ...source('a', '申请表。', { sources: ['semantic', 'graph'] }),
      contentRange: { start: 2, end: 6 },
    };
    const result = buildDecisionResult(
      {
        ...base,
        status: 'partial',
        context: { items: [item] } as any,
        generated: {
          status: 'answered',
          answer: '申请表。 [S1]',
          claims: [
            {
              text: '申请表。',
              evidence: [{ sourceId: 'S1', quote: '申请表。' }],
            },
          ],
        } as any,
      },
      new AnswerCitationService(),
    );
    expect(result.contexts[0]).toMatchObject({
      sourceType: 'graph',
      contentRange: { start: 2, end: 6 },
    });
    expect(result.citations[0].sourceId).toBe('S1');
  });
});
