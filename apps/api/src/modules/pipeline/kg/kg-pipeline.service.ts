import { IndexBuildOptions } from '../../indexing/index-build-options';
import { Injectable } from '@nestjs/common';
import { DocumentContentStore } from '../../documents/document-content.store';
import { DocumentChunksService } from '../chunk/document-chunks.service';
import { ingestionStage } from '../../ingestion/ingestion-stage';
import { GraphExtractionService } from './graph-extraction.service';
import { GraphIndexService } from './graph-index.service';
import { IndexGenerationStore } from '../../indexing/index-generation.store';
import { IndexBuildService } from '../../indexing/index-build.service';
import { markdownBlocks } from '../../ingestion/markdown-blocks';
import { tableLocations } from './table-location-mentions';

@Injectable()
export class KgPipelineService {
  constructor(
    private readonly contentStore: DocumentContentStore,
    private readonly chunker: DocumentChunksService,
    private readonly extractor: GraphExtractionService,
    private readonly graphIndex: GraphIndexService,
    private readonly generations: IndexGenerationStore,
    private readonly builds: IndexBuildService,
  ) {}

  async rebuildDocument(
    documentId: string,
    expectedVersion: number,
    options?: IndexBuildOptions,
    releaseContentId?: string,
  ): Promise<{
    chunks: number;
    entities: number;
    relations: number;
    skipped?: boolean;
  }> {
    const document = await this.generations.capture(
      documentId,
      expectedVersion,
      ...(releaseContentId ? [releaseContentId] : []),
    );
    if (!document || (options && document.contentId !== options.contentId)) {
      return { chunks: 0, entities: 0, relations: 0, skipped: true };
    }

    let counts = { chunks: 0, entities: 0, relations: 0 };
    const activated = await this.builds.build(
      document,
      'kg',
      async (generation, report) => {
        await report('content');
        const content = await this.contentStore.findByContentId(
          document.contentId,
        );
        if (!content) {
          throw new Error(`document content not found: ${document.contentId}`);
        }

        await report('chunk');
        const chunks = await this.chunker.forContent(
          document.id,
          document.contentId,
          content,
        );

        const tables =
          content.tables ??
          (chunks.some((chunk) =>
            chunk.ranges.some((range) => range.source?.tableId),
          )
            ? markdownBlocks(content.markdown, content.sections).flatMap(
                (block) => (block.table ? [block.table] : []),
              )
            : []);
        const locations = tableLocations(tables);
        const graphChunks = chunks.map((chunk, index) => ({
          id: `${document.id}:v${document.version}:c${index}:${generation}`,
          documentId: document.id,
          version: document.version,
          chunkIndex: index,
          content: chunk.content,
        }));
        await report('graph_extract', 0, graphChunks.length);
        const extraction = await ingestionStage(
          'graph.extract',
          { documentId, chunks: graphChunks.length },
          () =>
            this.extractor.extract(
              graphChunks.map((chunk, index) => ({
                ...chunk,
                locations: chunks[index].ranges.flatMap((range) =>
                  locations(range.source),
                ),
              })),
              (completed) =>
                report('graph_extract', completed, graphChunks.length),
            ),
        );
        await report('index_write', 0, graphChunks.length);
        await this.graphIndex.stageDocument(
          document.id,
          document.version,
          generation,
          graphChunks,
          extraction.entities,
          extraction.mentions,
          extraction.relations,
        );
        await report('index_write', graphChunks.length, graphChunks.length);
        counts = {
          chunks: graphChunks.length,
          entities: extraction.entities.length,
          relations: extraction.relations.length,
        };
      },
      (generation) =>
        this.graphIndex.discardGeneration(document.id, generation),
      options,
    );
    return activated
      ? counts
      : { chunks: 0, entities: 0, relations: 0, skipped: true };
  }

  async deleteDocument(documentId: string): Promise<void> {
    await this.graphIndex.deleteDocument(documentId);
  }
}
