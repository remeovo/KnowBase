import { describe, it, expect, vi } from 'vitest';
import { AnswerDecisionService } from './answer-decision.service';
import { source } from '../answer.fixture';
import { AnswerProgress, queryKey } from './answer-progress';
const plan = {
  query: '材料',
  clarification: null,
  requirements: ['材料'],
};
describe('structured workflow contracts', () => {
  it.each([
    'not-json',
    '[]',
    JSON.stringify({ ...plan, tool: 'sql' }),
    JSON.stringify({ ...plan, requirements: [] }),
    JSON.stringify({ ...plan, requirements: ['材料', '材料'] }),
  ])('rejects invalid planning decisions %s', async (output) => {
    const model = { generate: vi.fn().mockResolvedValue(output) };
    await expect(
      new AnswerDecisionService(model).analyze('材料'),
    ).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
    expect(model.generate).toHaveBeenCalledOnce();
  });
  it.each([
    { items: [{ requirement: 1, status: 'supported', evidence: [] }] },
    {
      clarification: '你问的是哪个版本？',
      items: [
        {
          requirement: 1,
          status: 'supported',
          evidence: [{ sourceId: 'S1', quote: '申请表' }],
        },
      ],
    },
    {
      items: [
        {
          requirement: 1,
          status: 'supported',
          evidence: [{ sourceId: 'S2', quote: '表' }],
        },
      ],
    },
    {
      items: [
        {
          requirement: 1,
          status: 'missing',
          evidence: [{ sourceId: 'S1', quote: '表' }],
        },
      ],
    },
    { items: [{ requirement: 2, status: 'missing', evidence: [] }] },
    {
      items: [
        {
          requirement: 1,
          status: 'conflict',
          evidence: [
            { sourceId: 'S1', quote: '申请表' },
            { sourceId: 'S1', quote: '申请表' },
          ],
        },
      ],
    },
  ])('rejects invented evidence or omitted requirements %j', async (output) => {
    const service = new AnswerDecisionService({
      generate: async () => JSON.stringify(output),
    });
    await expect(
      service.assess('材料', plan, [source('a', '申请表')]),
    ).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
  });
  it('rejects a conflict based only on different currency escaping', async () => {
    const quote = '应缴 $120,000。';
    const indexed = String.raw`应缴 \$120,000。`;
    const model = {
      generate: async () =>
        JSON.stringify({
          items: [
            {
              requirement: 1,
              status: 'conflict',
              evidence: [
                { sourceId: 'S1', quote },
                { sourceId: 'S2', quote: indexed },
              ],
            },
          ],
        }),
    };
    await expect(
      new AnswerDecisionService(model).assess('金额', plan, [
        source('a', quote),
        source('b', indexed),
      ]),
    ).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
  });
  it('does not accept a graph summary as either original conflict quote', async () => {
    const service = new AnswerDecisionService({
      generate: async () =>
        JSON.stringify({
          items: [
            {
              requirement: 1,
              status: 'conflict',
              evidence: [
                { sourceId: 'S1', quote: '需要申请表。' },
                { sourceId: 'S2', quote: '无需申请表。' },
              ],
            },
          ],
        }),
    });
    await expect(
      service.assess('材料', plan, [
        source('a', '需要申请表。'),
        source('b', '无需申请表。', { sources: ['graph'] }),
      ]),
    ).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
  });
  it('rejects duplicate missing IDs and budget overflow before sending', async () => {
    const model = {
      generate: vi.fn().mockResolvedValue('{"supported":true,"missing":[1,1]}'),
    };
    const service = new AnswerDecisionService(model);
    await expect(
      service.review('材料', plan, { items: [] }, [], []),
    ).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
    await expect(
      service.assess('材料', plan, [source('a', '资料'.repeat(20000))]),
    ).rejects.toMatchObject({ code: 'ANSWER_BUDGET_EXCEEDED' });
    expect(model.generate).toHaveBeenCalledOnce();
  });
  it('counts evidence identity and body changes, not score or title changes', () => {
    const p = new AnswerProgress(),
      a = source('a', '原文');
    expect(p.recordEvidence([a])).toBe(1);
    expect(p.recordEvidence([{ ...a, score: 1, title: 'new' }])).toBe(0);
    expect(p.recordEvidence([{ ...a, content: '新版' }])).toBe(1);
    expect(p.recordQuery('额度是多少？')).toBe(true);
    expect(p.recordQuery('额度 是多少?')).toBe(false);
    expect(queryKey('不允许12天')).not.toBe(queryKey('允许2天'));
  });
});
