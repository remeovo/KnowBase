import { describe, expect, it, vi } from 'vitest';
import { AnswerContextService } from './answer-context.service';
import { AnswerParentContextService } from './answer-parent-context.service';
import { AnswerPromptService } from './answer-prompt.service';
import { AnswerCitationService } from './answer-citation.service';
import { parseAnswerOutput } from './answer-output';
import { AnswerFailure } from './answer-failure';
import { source } from './answer.fixture';
import { ANSWER_PROMPT_MAX_BYTES } from './answer-budget';
const primary = (id: string) =>
  source(id, `材料${id}。`, {
    sourceReference: {
      version: 1,
      generation: 'g',
      contentId: 'b',
      chunkIndex: 0,
    },
  });
function fixture(neighbors = vi.fn().mockResolvedValue([])) {
  const prompts = new AnswerPromptService();
  const base = new AnswerContextService(prompts);
  return {
    prompts,
    base,
    neighbors,
    service: new AnswerParentContextService(base, { neighbors } as any),
  };
}
describe('budgeted parent context assembly', () => {
  it('preserves every primary block and supplements neighbors fairly with separate source IDs', async () => {
    const { service, base, neighbors } = fixture();
    const items = [primary('a'), primary('b')];
    neighbors.mockImplementation(async (item) => [
      source(item.documentId + '1', '附加材料。'),
      source(item.documentId + '2', '办理条件。'),
    ]);
    const result = await service.build('需要哪些材料？', items);
    expect(result.items.slice(0, 2)).toEqual(
      base.build('需要哪些材料？', items).items,
    );
    expect(result.items.slice(2).map((i) => i.documentId)).toEqual([
      'doc-doc-a1',
      'doc-doc-b1',
      'doc-doc-a2',
      'doc-doc-b2',
    ]);
    expect(result.expansion.added).toBe(4);
    const parsed = parseAnswerOutput(
      JSON.stringify({
        status: 'answered',
        claims: [
          {
            text: '需要附加材料。',
            evidence: [{ sourceId: 'S3', quote: '附加材料。' }],
          },
        ],
      }),
      result.items,
    )!;
    expect(
      new AnswerCitationService().build(
        parsed.answer,
        result.items,
        parsed.claims,
      )[0].chunkId,
    ).toBe(result.items[2].chunkId);
    expect(
      parseAnswerOutput(
        JSON.stringify({
          status: 'answered',
          claims: [
            {
              text: '需要材料。',
              evidence: [{ sourceId: 'S1', quote: '附加材料。' }],
            },
          ],
        }),
        result.items,
      ),
    ).toBeNull();
  });
  it('bounds total items, full repaired prompt bytes and deduplicates neighbors', async () => {
    const { service, prompts, neighbors } = fixture();
    const items = Array.from({ length: 5 }, (_, i) => primary(String(i)));
    neighbors.mockResolvedValue([
      items[0],
      source('huge', '很长。'.repeat(30000)),
      ...Array.from({ length: 8 }, (_, i) =>
        source('extra' + i, '补充条件。'),
      ),
    ]);
    const result = await service.build('条件？', items);
    expect(result.items).toHaveLength(10);
    expect(result.items.slice(0, 5)).toEqual(items);
    expect(
      Buffer.byteLength(prompts.repair(result.prompt)),
    ).toBeLessThanOrEqual(ANSWER_PROMPT_MAX_BYTES);
    expect(new Set(result.items.map((i) => i.chunkId)).size).toBe(10);
  });
  it('keeps the baseline exactly when the parent store fails, but never swallows revocation', async () => {
    const { service, base, neighbors } = fixture();
    const items = [primary('a')];
    neighbors.mockRejectedValueOnce(new Error('index offline'));
    expect(await service.build('问题', items)).toEqual({
      ...base.build('问题', items),
      expansion: {
        policy: 'fixed',
        added: 0,
        candidates: 0,
        failed: 1,
      },
    });
    neighbors.mockRejectedValueOnce(
      new AnswerFailure('ANSWER_SOURCE_CHANGED', 'revoked'),
    );
    await expect(service.build('问题', items)).rejects.toMatchObject({
      code: 'ANSWER_SOURCE_CHANGED',
    });
  });
});

describe('second-query context supplement', () => {
  it('keeps original source ordering and IDs before admitting newly retrieved sources', async () => {
    const prompts = new AnswerPromptService();
    const sources = {
      neighbors: vi.fn().mockResolvedValue([]),
      validate: vi.fn().mockResolvedValue(undefined),
    };
    const service = new AnswerParentContextService(
      new AnswerContextService(prompts),
      sources as any,
    );
    const original = await service.build('申请材料和额度', [
      source('a', '须有申请表。'),
    ]);
    const result = await service.supplement('申请材料和额度', original, [
      source('a', '须有申请表。'),
      source('b', '额度五千元。'),
    ]);
    expect(result.items).toEqual([
      source('a', '须有申请表。'),
      source('b', '额度五千元。'),
    ]);
    expect(sources.validate).toHaveBeenCalledWith(
      original.items[0],
      undefined,
    );
    expect(result.prompt).toContain('额度五千元。');
  });
  it('does not admit new evidence when a retained source changed version, generation or visibility', async () => {
    const prompts = new AnswerPromptService();
    const sources = {
      neighbors: vi.fn().mockResolvedValue([]),
      validate: vi.fn(),
    };
    const service = new AnswerParentContextService(
      new AnswerContextService(prompts),
      sources as any,
    );
    const original = await service.build('材料', [
      source('a', '申请表。'),
    ]);
    sources.validate.mockRejectedValue(
      new AnswerFailure('ANSWER_SOURCE_CHANGED', 'changed'),
    );
    await expect(
      service.supplement('材料', original, [source('b', '身份证。')]),
    ).rejects.toMatchObject({ code: 'ANSWER_SOURCE_CHANGED' });
  });
});
