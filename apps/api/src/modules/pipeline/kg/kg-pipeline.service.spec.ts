import { describe, expect, it, vi } from 'vitest';
vi.mock('../../documents/entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
import { KgPipelineService } from './kg-pipeline.service';
import { MarkdownChunkerService } from '../chunk/markdown-chunker.service';
import { ConfigService } from '@nestjs/config';
import { IndexBuildService } from '../../indexing/index-build.service';

function fixture() {
  const document = {
    id: 'doc',
    version: 3,
    contentId: 'body',
    status: 'PUBLISHED',
  };
  const generations = {
    capture: vi.fn().mockResolvedValue(document),
    activate: vi.fn().mockResolvedValue(true),
  };
  const content = {
    findByContentId: vi.fn().mockResolvedValue({ markdown: '# Source' }),
  };
  const chunker = {
    forContent: vi
      .fn()
      .mockResolvedValue([
        { content: 'One', embeddingText: 'One', ranges: [] },
      ]),
  };
  const extractor = {
    extract: vi
      .fn()
      .mockImplementation(
        async (
          chunks: unknown[],
          onCompleted: (completed: number) => Promise<void>,
        ) => {
          await onCompleted(chunks.length);
          return { entities: [], mentions: [], relations: [] };
        },
      ),
  };
  const index = {
    stageDocument: vi.fn(),
    discardGeneration: vi.fn(),
    deleteDocument: vi.fn(),
  };
  const progress = {
    start: vi.fn(),
    report: vi.fn(),
    finish: vi.fn(),
    prune: vi.fn(),
  };
  const service = new KgPipelineService(
    content as any,
    chunker as any,
    extractor as any,
    index as any,
    generations as any,
    new IndexBuildService(generations as any, progress as any),
  );
  return { service, generations, extractor, index, content, chunker, progress };
}
describe('KgPipelineService generations', () => {
  it('uses generation-specific chunk IDs and activates only after the Neo4j transaction', async () => {
    const { service, index, extractor, generations } = fixture();
    expect(await service.rebuildDocument('doc', 3)).toEqual({
      chunks: 1,
      entities: 0,
      relations: 0,
    });
    const generation = index.stageDocument.mock.calls[0][2];
    expect(extractor.extract).toHaveBeenCalledWith(
      [expect.objectContaining({ id: `doc:v3:c0:${generation}` })],
      expect.any(Function),
    );
    expect(generations.activate).toHaveBeenCalledWith(
      expect.objectContaining({ version: 3 }),
      'kg',
      generation,
    );
  });
  it('resolves table locations from older content during a normal generation rebuild', async () => {
    const { service, content, chunker, extractor, index } = fixture();
    const markdown =
      '# Manifest\n\n| ID | Destination | Pallets |\n| --- | --- | --- |\n| 1000 | Zebrafish Quay | 0 |';
    const chunks = await new MarkdownChunkerService(
      new ConfigService(),
    ).splitStructured(markdown);
    content.findByContentId.mockResolvedValueOnce({ markdown });
    chunker.forContent.mockResolvedValueOnce(chunks);

    await service.rebuildDocument('doc', 3);
    expect(extractor.extract).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          content: chunks[0].content,
          locations: [{ name: 'Zebrafish Quay', type: '地点' }],
        }),
      ],
      expect.any(Function),
    );
    expect(index.stageDocument.mock.calls[0][3][0]).not.toHaveProperty(
      'locations',
    );
  });
  it('skips stale, deleted or unpublished source without extraction', async () => {
    const { service, generations, extractor } = fixture();
    generations.capture.mockResolvedValueOnce(null);
    expect(await service.rebuildDocument('doc', 2)).toMatchObject({
      skipped: true,
    });
    expect(extractor.extract).not.toHaveBeenCalled();
  });
  it('preserves the current head if extraction fails', async () => {
    const { service, extractor, generations, index } = fixture();
    extractor.extract.mockRejectedValueOnce(new Error('invalid extraction'));
    await expect(service.rebuildDocument('doc', 3)).rejects.toThrow(
      'invalid extraction',
    );
    expect(index.stageDocument).not.toHaveBeenCalled();
    expect(generations.activate).not.toHaveBeenCalled();
  });
  it('discards obsolete staged graphs after the final version check', async () => {
    const { service, generations, index } = fixture();
    generations.activate.mockResolvedValueOnce(false);
    expect(await service.rebuildDocument('doc', 3)).toMatchObject({
      skipped: true,
    });
    expect(index.discardGeneration).toHaveBeenCalledWith(
      'doc',
      index.stageDocument.mock.calls[0][2],
    );
  });
  it('delegates deletion to the guarded graph adapter', async () => {
    const { service, index } = fixture();
    await service.deleteDocument('doc');
    expect(index.deleteDocument).toHaveBeenCalledWith('doc');
  });
  it('reports graph phases and records missing content before extraction', async () => {
    const { service, content, extractor, progress } = fixture();
    await service.rebuildDocument('doc', 3);
    expect(progress.report.mock.calls.map(([, ...event]) => event)).toEqual([
      ['content', 0, 0],
      ['chunk', 0, 0],
      ['graph_extract', 0, 1],
      ['graph_extract', 1, 1],
      ['index_write', 0, 1],
      ['index_write', 1, 1],
      ['activating', 0, 0],
    ]);
    content.findByContentId.mockResolvedValueOnce(null);
    extractor.extract.mockClear();
    await expect(service.rebuildDocument('doc', 3)).rejects.toThrow(
      'content not found',
    );
    expect(progress.finish.mock.calls.at(-1)?.[1]).toBe('failed');
    expect(extractor.extract).not.toHaveBeenCalled();
  });
});
