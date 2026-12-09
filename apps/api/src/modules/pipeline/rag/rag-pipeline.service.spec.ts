import { describe, expect, it, vi } from 'vitest';
vi.mock('../../documents/entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
import { RagPipelineService } from './rag-pipeline.service';
import { IndexBuildService } from '../../indexing/index-build.service';

function fixture() {
  const document = {
    id: 'doc',
    version: 3,
    contentId: 'body',
    status: 'PUBLISHED',
    title: 'Source',
  };
  const generations = {
    capture: vi.fn().mockResolvedValue(document),
    activate: vi.fn().mockResolvedValue(true),
  };
  const content = {
    findByContentId: vi.fn().mockResolvedValue({ markdown: '# Source' }),
  };
  const chunker = {
    forContent: vi.fn().mockResolvedValue([
      { content: 'One', embeddingText: 'One' },
      { content: 'Two', embeddingText: 'Two' },
    ]),
  };
  const embedding = {
    embed: vi.fn().mockResolvedValue([[0.1], [0.2]]),
  };
  const index = {
    stageChunks: vi.fn(),
    discardGeneration: vi.fn(),
    deleteDocument: vi.fn(),
  };
  const progress = {
    start: vi.fn(),
    report: vi.fn(),
    finish: vi.fn(),
    prune: vi.fn(),
  };
  const chunkText = {
    forChunks: vi.fn((chunks) =>
      chunks.map((chunk) => ({
        ...chunk,
        retrievalText: 'Source\n' + chunk.content,
      })),
    ),
  };
  const worksheets = { forContent: vi.fn().mockResolvedValue([]) };
  const service = new RagPipelineService(
    content as any,
    chunker as any,
    embedding as any,
    index as any,
    generations as any,
    new IndexBuildService(generations as any, progress as any),
    chunkText as any,
    worksheets as any,
  );
  return {
    service,
    generations,
    content,
    chunker,
    embedding,
    index,
    progress,
    chunkText,
    worksheets,
  };
}
describe('RagPipelineService generations', () => {
  it('indexes native worksheet evidence with its origin and maintains ordinary chunk numbering', async () => {
    const { service, worksheets, index, generations, embedding } = fixture();
    generations.capture.mockResolvedValueOnce({
      id: 'doc',
      version: 3,
      title: 'Budget',
      contentId: 'body',
      fileName: 'budget.xlsx',
    });
    worksheets.forContent.mockResolvedValueOnce([
      {
        content: '预算!B2 公式 =SUM(B1)，无缓存结果',
        ranges: [],
        headingPath: [],
        worksheet: { sheet: '预算', cellRange: 'B2' },
      },
    ]);
    embedding.embed.mockResolvedValueOnce([[0.1], [0.2], [0.3]]);
    await service.rebuildDocument('doc', 3);
    expect(worksheets.forContent).toHaveBeenCalledWith(
      'doc',
      'body',
      'budget.xlsx',
    );
    expect(index.stageChunks.mock.calls[0][2][2]).toMatchObject({
      id: 'doc:v3:c2',
      metadata: {
        ranges: [],
        worksheet: { sheet: '预算', cellRange: 'B2' },
      },
    });
  });

  it('persists a versioned parent layout with unchanged child text and cached embedding inputs', async () => {
    const { service, content, chunker, index, embedding } = fixture();
    content.findByContentId.mockResolvedValueOnce({
      markdown: '# A\n\nOne\n\nTwo',
    });
    chunker.forContent.mockResolvedValueOnce([
      {
        content: 'One',
        embeddingText: 'One',
        headingPath: ['A'],
        ranges: [{ start: 5, end: 8 }],
      },
      {
        content: 'Two',
        embeddingText: 'Two',
        headingPath: ['A'],
        ranges: [{ start: 10, end: 13 }],
      },
    ] as any);
    await service.rebuildDocument('doc', 3);
    const staged = index.stageChunks.mock.calls[0][2];
    expect(staged.map((c) => c.content)).toEqual(['One', 'Two']);
    expect(staged[0].metadata.parentSection).toMatchObject({
      schema: 'parent-section-v1',
      firstChunk: 0,
      lastChunk: 1,
      start: 5,
      end: 13,
    });
    expect(staged[1].metadata.parentSection).toEqual(
      staged[0].metadata.parentSection,
    );
    expect(embedding.embed.mock.calls[0][1]).toEqual([
      'Source\nOne',
      'Source\nTwo',
    ]);
  });
  it('does not write or activate when context assembly fails', async () => {
    const { service, chunkText, index, generations, progress } = fixture();
    chunkText.forChunks.mockImplementationOnce(() => {
      throw new Error('context failed');
    });
    await expect(service.rebuildDocument('doc', 3)).rejects.toThrow(
      'context failed',
    );
    expect(index.stageChunks).not.toHaveBeenCalled();
    expect(generations.activate).not.toHaveBeenCalled();
    expect(progress.finish.mock.calls.at(-1)?.[1]).toBe('failed');
  });
  it('activates an empty batch without calling the embedding provider', async () => {
    const { service, chunker, embedding, index } = fixture();
    chunker.forContent.mockResolvedValueOnce([]);
    expect(await service.rebuildDocument('doc', 3)).toEqual({ chunks: 0 });
    expect(embedding.embed).not.toHaveBeenCalled();
    expect(index.stageChunks).toHaveBeenCalledWith(
      'doc',
      expect.any(String),
      [],
      expect.objectContaining({ id: 'doc' }),
    );
  });
  it('stages all embeddings before activating a complete generation', async () => {
    const { service, index, generations, chunkText, embedding } = fixture();
    expect(await service.rebuildDocument('doc', 3)).toEqual({ chunks: 2 });
    expect(chunkText.forChunks).toHaveBeenCalledOnce();
    expect(chunkText.forChunks).toHaveBeenCalledWith(
      expect.any(Array),
      'Source',
    );
    expect(embedding.embed).toHaveBeenCalledWith(
      'doc',
      ['Source\nOne', 'Source\nTwo'],
      expect.any(Function),
    );
    expect(generations.capture).toHaveBeenCalledWith('doc', 3);
    expect(index.stageChunks).toHaveBeenCalledWith(
      'doc',
      expect.any(String),
      [
        expect.objectContaining({ id: 'doc:v3:c0', embedding: [0.1] }),
        expect.objectContaining({ id: 'doc:v3:c1', embedding: [0.2] }),
      ],
      expect.objectContaining({ id: 'doc' }),
    );
    expect(generations.activate).toHaveBeenCalledWith(
      expect.objectContaining({ version: 3 }),
      'rag',
      index.stageChunks.mock.calls[0][1],
    );
  });
  it('skips obsolete messages before model calls', async () => {
    const { service, generations, embedding, index } = fixture();
    generations.capture.mockResolvedValueOnce(null);
    expect(await service.rebuildDocument('doc', 2)).toEqual({
      chunks: 0,
      skipped: true,
    });
    expect(embedding.embed).not.toHaveBeenCalled();
    expect(index.stageChunks).not.toHaveBeenCalled();
  });
  it('does not activate an invalid embedding batch', async () => {
    const { service, embedding, generations, index } = fixture();
    embedding.embed.mockResolvedValueOnce([[0.1]]);
    await expect(service.rebuildDocument('doc', 3)).rejects.toThrow(
      'embedding count',
    );
    expect(generations.activate).not.toHaveBeenCalled();
    expect(index.stageChunks).not.toHaveBeenCalled();
  });
  it('discards partial writes without changing the previous head', async () => {
    const { service, index, generations } = fixture();
    index.stageChunks.mockRejectedValueOnce(new Error('bulk failed'));
    await expect(service.rebuildDocument('doc', 3)).rejects.toThrow(
      'bulk failed',
    );
    expect(generations.activate).not.toHaveBeenCalled();
    expect(index.discardGeneration).toHaveBeenCalledWith(
      'rag',
      index.stageChunks.mock.calls[0][1],
    );
  });
  it('discards a build superseded during embedding or indexing', async () => {
    const { service, generations, index } = fixture();
    generations.activate.mockResolvedValueOnce(false);
    expect(await service.rebuildDocument('doc', 3)).toEqual({
      chunks: 0,
      skipped: true,
    });
    expect(index.discardGeneration).toHaveBeenCalled();
  });
  it('records cached/new vector progress and records failures before any index write', async () => {
    const { service, embedding, content, progress, index } = fixture();
    embedding.embed.mockImplementationOnce(async (_id, _texts, report) => {
      await report(1, 2);
      await report(2, 2);
      return [[0.1], [0.2]];
    });
    await service.rebuildDocument('doc', 3);
    expect(progress.report.mock.calls.map(([, ...event]) => event)).toEqual([
      ['content', 0, 0],
      ['chunk', 0, 0],
      ['embedding', 0, 2],
      ['embedding', 1, 2],
      ['embedding', 2, 2],
      ['index_write', 0, 2],
      ['index_write', 2, 2],
      ['activating', 0, 0],
    ]);
    content.findByContentId.mockResolvedValueOnce(null);
    index.stageChunks.mockClear();
    await expect(service.rebuildDocument('doc', 3)).rejects.toThrow(
      'content not found',
    );
    expect(progress.finish.mock.calls.at(-1)?.[1]).toBe('failed');
    expect(index.stageChunks).not.toHaveBeenCalled();
  });
});
