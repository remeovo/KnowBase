import { Injectable } from '@nestjs/common';
import { AuthUser } from '../../auth/auth.types';
import { HybridSearchItem } from '../../search/hybrid-search.service';
import { DocumentQueryService } from '../../documents/document-query.service';
import { IndexGenerationStore } from '../../indexing/index-generation.store';
import { VectorIndexService } from '../../pipeline/vector-index/vector-index.service';
import { checkAnswerDeadline } from '../../answer/answer-execution';
import { AnswerFailure } from '../../answer/answer-failure';

@Injectable()
export class ParentContextSourceService {
  constructor(
    private readonly documents: DocumentQueryService,
    private readonly generations: IndexGenerationStore,
    private readonly index: VectorIndexService,
  ) {}

  async neighbors(
    anchor: HybridSearchItem,
    user: AuthUser | undefined,
  ): Promise<HybridSearchItem[]> {
    const ref = anchor.sourceReference;
    if (
      !user ||
      !ref ||
      !anchor.chunkId ||
      !anchor.content ||
      anchor.sources.includes('graph')
    )
      return [];
    await this.current(anchor, user);
    const chunks = await this.index.parentChunks(
      anchor.documentId,
      ref.version,
      ref.generation,
      ref.chunkIndex,
      anchor.content,
    );
    const document = await this.current(anchor, user);
    return chunks.map((chunk) => {
      if (
        chunk.documentId !== document.id ||
        chunk.version !== ref.version ||
        chunk.generation !== ref.generation ||
        chunk.id !==
          `${document.id}:v${ref.version}:c${chunk.chunkIndex}:${ref.generation}`
      )
        throw new Error('Foreign parent evidence');
      return {
        ...anchor,
        title: document.title,
        content: chunk.content,
        chunkId: chunk.id,
        chunkIndex: chunk.chunkIndex,
        sourceReference: { ...ref, chunkIndex: chunk.chunkIndex },
        sourceRevisions: [
          { documentId: document.id, version: ref.version },
        ],
        keywordScore: null,
        semanticScore: null,
        contextOrigin: {
          kind: 'parent-neighbor' as const,
          anchorChunkId: anchor.chunkId!,
          parentSectionId: chunk.parent.id,
        },
      };
    });
  }

  async validate(
    anchor: HybridSearchItem,
    user: AuthUser | undefined,
  ): Promise<void> {
    if (!anchor.sourceReference || anchor.sources.includes('graph'))
      return;
    await this.current(anchor, user);
  }

  private async current(
    anchor: HybridSearchItem,
    user: AuthUser | undefined,
  ) {
    const ref = anchor.sourceReference!;
    if (
      !user ||
      anchor.documentVersion !== ref.version ||
      anchor.chunkIndex !== ref.chunkIndex ||
      anchor.chunkId !==
        `${anchor.documentId}:v${ref.version}:c${ref.chunkIndex}:${ref.generation}`
    )
      throw new AnswerFailure(
        'ANSWER_SOURCE_CHANGED',
        'Parent source identity is inconsistent',
      );
    checkAnswerDeadline();
    const [document] = await this.documents.findPublishedByIds(
      [anchor.documentId],
      user,
    );
    if (
      !document ||
      document.version !== ref.version ||
      document.contentId !== ref.contentId ||
      !(
        await this.generations.active(
          'rag',
          [document.id],
          [{ documentId: document.id, version: ref.version }],
        )
      ).includes(ref.generation)
    )
      throw new AnswerFailure(
        'ANSWER_SOURCE_CHANGED',
        'Parent source is no longer current or visible',
      );
    checkAnswerDeadline();
    return document;
  }
}
