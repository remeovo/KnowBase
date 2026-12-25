import { IndexBuildOptions } from '../../indexing/index-build-options';
import { Injectable } from '@nestjs/common';
import type { DocumentIndexMessage } from '../../message-queue/message-queue.types';
import { VectorIndexService } from '../vector-index/vector-index.service';
import { IndexGenerationStore } from '../../indexing/index-generation.store';
import { IndexBuildService } from '../../indexing/index-build.service';

@Injectable()
export class SearchPipelineService {
  constructor(
    private readonly vectorIndex: VectorIndexService,
    private readonly generations: IndexGenerationStore,
    private readonly builds: IndexBuildService,
  ) {}

  async indexDocument(
    message: DocumentIndexMessage,
    options?: IndexBuildOptions,
  ): Promise<void> {
    const document = await this.generations.capture(
      message.documentId,
      message.version,
      ...(message.releaseContentId ? [message.releaseContentId] : []),
    );
    if (!document || (options && document.contentId !== options.contentId))
      return;
    await this.builds.build(
      document,
      'search',
      async (generation, report) => {
        await report('index_write', 0, 1);
        await this.vectorIndex.indexDocument({
          id: message.documentId,
          generation,
          document: {
            ...(message.releaseContentId ? document : message.metadata),
            id: message.documentId,
            document_version: message.version,
            content: message.markdown,
          },
        });
        await report('index_write', 1, 1);
      },
      (generation) => this.vectorIndex.discardGeneration('search', generation),
      options,
    );
  }

  async deleteDocument(id: string): Promise<void> {
    await this.vectorIndex.deleteDocument(id, 'search');
  }
}
