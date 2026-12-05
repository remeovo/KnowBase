import { describe, expect, it, vi } from 'vitest';
import { ParentContextSourceService } from './parent-context-source.service';
import { source } from '../../answer/answer.fixture';
const user = {
  id: 'u',
  role: 'MEMBER' as const,
  username: 'u',
  displayName: 'u',
  team: 't',
};
const anchor = () =>
  source('a', '申请材料', {
    chunkId: 'doc-a:v1:c1:g',
    chunkIndex: 1,
    sourceReference: {
      version: 1,
      contentId: 'body',
      generation: 'g',
      chunkIndex: 1,
    },
  });
function fixture() {
  const doc = {
    id: 'doc-a',
    version: 1,
    contentId: 'body',
    title: 'A',
  };
  const documents = {
    findPublishedByIds: vi.fn().mockResolvedValue([doc]),
  };
  const generations = { active: vi.fn().mockResolvedValue(['g']) };
  const index = {
    parentChunks: vi.fn().mockResolvedValue([
      {
        id: 'doc-a:v1:c2:g',
        documentId: 'doc-a',
        version: 1,
        generation: 'g',
        chunkIndex: 2,
        content: '还须提交回执。',
        parent: { id: 'a'.repeat(64) },
      },
    ]),
  };
  return {
    documents,
    generations,
    index,
    service: new ParentContextSourceService(
      documents as any,
      generations as any,
      index as any,
    ),
  };
}
describe('authorized parent context source', () => {
  it('checks visibility/version/content/generation before and after reading and gives siblings their own citations', async () => {
    const { service, documents, generations, index } = fixture();
    const items = await service.neighbors(anchor(), user);
    expect(documents.findPublishedByIds).toHaveBeenCalledTimes(2);
    expect(generations.active).toHaveBeenCalledTimes(2);
    expect(index.parentChunks).toHaveBeenCalledWith(
      'doc-a',
      1,
      'g',
      1,
      '申请材料',
    );
    expect(items[0]).toMatchObject({
      chunkId: 'doc-a:v1:c2:g',
      sourceReference: {
        chunkIndex: 2,
        contentId: 'body',
        generation: 'g',
      },
      contextOrigin: { anchorChunkId: 'doc-a:v1:c1:g' },
    });
  });
  it.each(['hidden', 'version', 'content', 'generation'])(
    'rejects %s changes during the parent read',
    async (kind) => {
      const { service, documents, generations } = fixture();
      if (kind === 'hidden')
        documents.findPublishedByIds
          .mockResolvedValueOnce([
            { id: 'doc-a', version: 1, contentId: 'body' },
          ])
          .mockResolvedValueOnce([]);
      if (kind === 'version')
        documents.findPublishedByIds.mockResolvedValue([
          { id: 'doc-a', version: 2, contentId: 'body' },
        ]);
      if (kind === 'content')
        documents.findPublishedByIds.mockResolvedValue([
          { id: 'doc-a', version: 1, contentId: 'other' },
        ]);
      if (kind === 'generation')
        generations.active
          .mockResolvedValueOnce(['g'])
          .mockResolvedValueOnce(['new']);
      await expect(
        service.neighbors(anchor(), user),
      ).rejects.toMatchObject({
        code: 'ANSWER_SOURCE_CHANGED',
      });
    },
  );
  it('does not query for anonymous, graph or unreferenced sources', async () => {
    const { service, index } = fixture();
    expect(await service.neighbors(anchor(), undefined)).toEqual([]);
    expect(
      await service.neighbors({ ...anchor(), sources: ['graph'] }, user),
    ).toEqual([]);
    expect(await service.neighbors(source('x', 'x'), user)).toEqual([]);
    expect(index.parentChunks).not.toHaveBeenCalled();
  });
  it('rejects a foreign child and propagates persistence errors without making fake evidence', async () => {
    const { service, index } = fixture();
    index.parentChunks.mockResolvedValueOnce([{ documentId: 'foreign' }]);
    await expect(service.neighbors(anchor(), user)).rejects.toThrow(
      'Foreign',
    );
    index.parentChunks.mockRejectedValueOnce(new Error('offline'));
    await expect(service.neighbors(anchor(), user)).rejects.toThrow(
      'offline',
    );
  });
});

it('revalidates retained evidence without fetching or expanding parent text', async () => {
  const { service, documents, generations, index } = fixture();
  await service.validate(anchor(), user);
  expect(documents.findPublishedByIds).toHaveBeenCalledOnce();
  expect(generations.active).toHaveBeenCalledOnce();
  expect(index.parentChunks).not.toHaveBeenCalled();
  generations.active.mockResolvedValue(['new-generation']);
  await expect(service.validate(anchor(), user)).rejects.toMatchObject({
    code: 'ANSWER_SOURCE_CHANGED',
  });
});
