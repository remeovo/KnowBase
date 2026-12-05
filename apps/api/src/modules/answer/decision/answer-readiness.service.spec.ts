import { describe, it, expect, vi } from 'vitest';
import { AnswerReadinessService } from './answer-readiness.service';
const user = { id: 'u', role: 'MEMBER' } as any;
function setup(
  doc: any = {
    id: 'd',
    title: '差旅规范',
    version: 2,
    status: 'PUBLISHED',
    parseStatus: 'READY',
  },
) {
  const documents = {
      findAll: vi.fn().mockResolvedValue({ items: doc ? [doc] : [] }),
    },
    generations = { active: vi.fn().mockResolvedValue([]) };
  return {
    documents,
    generations,
    service: new AnswerReadinessService(
      documents as any,
      generations as any,
    ),
  };
}
describe('bounded source readiness', () => {
  it('only marks explicitly mentioned visible current sources without active RAG index', async () => {
    const f = setup();
    expect(
      await f.service.pending('《差旅规范》的额度是多少？', user),
    ).toBe(true);
    expect(f.generations.active).toHaveBeenCalledWith(
      'rag',
      ['d'],
      [{ documentId: 'd', version: 2 }],
    );
    expect(f.documents.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ keyword: '差旅规范' }),
      user,
    );
  });
  it('returns ready after updated generation activates', async () => {
    const f = setup();
    f.generations.active.mockResolvedValue(['new']);
    expect(
      await f.service.pending('《差旅规范》的额度是多少？', user),
    ).toBe(false);
  });
  it('does not disclose an unauthorized or unrelated draft, or guess readiness for anonymous callers', async () => {
    const f = setup({ id: 'd', title: '无关草稿', status: 'DRAFT' });
    expect(await f.service.pending('差旅规范？', user)).toBe(false);
    expect(await f.service.pending('差旅规范？')).toBe(false);
    expect(f.generations.active).not.toHaveBeenCalled();
  });
  it('propagates infrastructure errors rather than claiming an update is pending', async () => {
    const f = setup();
    f.documents.findAll.mockRejectedValue(new Error('db unavailable'));
    await expect(f.service.pending('差旅规范？', user)).rejects.toThrow(
      'db unavailable',
    );
  });
});
