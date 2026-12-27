import { RagIndexGateway } from '../pipeline/semantic-index/rag-index.gateway';
import { observeAsyncStage } from '../observability/answer-telemetry';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DocumentQueryService } from '../documents/document-query.service';
import { EmbeddingService } from '../pipeline/embedding/embedding.service';
import { VectorChunkSearchItem } from '../pipeline/vector-index/vector-index.service';
import { SemanticSearchDto } from './dto/semantic-search.dto';
import { AuthUser } from '../auth/auth.types';
import type { SourceReference } from './source-reference';
import { RecallUnavailable } from './recall-unavailable';

export interface SemanticSearchItem {
  sourceReference?: SourceReference;
  chunkId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  score: number | null;
  document: {
    title: string;
    category: string | null;
    team: string | null;
    tags: string[];
  };
}

export interface SemanticSearchResult {
  query: string;
  topK: number;
  items: SemanticSearchItem[];
}

export type RecallRoute = 'keyword' | 'semantic';
export interface RecallTrace extends SemanticSearchResult {
  route: RecallRoute;
  rawCandidates: VectorChunkSearchItem[];
  eligibleCandidates: SemanticSearchItem[];
  elapsedMs: number;
  timings: {
    visibilityMs: number;
    embeddingMs: number;
    indexMs: number;
    metadataMs: number;
  };
}

@Injectable()
export class RagQueryService {
  constructor(
    private readonly embedding: EmbeddingService,
    private readonly vectorIndex: RagIndexGateway,
    private readonly documentQuery: DocumentQueryService,
  ) {}

  async search(
    query: SemanticSearchDto,
    user?: AuthUser,
    signal?: AbortSignal,
  ): Promise<SemanticSearchResult> {
    const {
      query: text,
      topK,
      items,
    } = await this.recall(query, 'semantic', user, signal);
    return { query: text, topK, items };
  }

  async searchDocument(
    documentId: string,
    query: SemanticSearchDto,
    user: AuthUser,
    signal: AbortSignal,
  ): Promise<SemanticSearchItem[]> {
    const { items } = await this.recall(
      query,
      'semantic',
      user,
      signal,
      documentId,
    );
    return items;
  }

  async searchKeywordChunks(
    query: SemanticSearchDto,
    user?: AuthUser,
    signal?: AbortSignal,
  ): Promise<SemanticSearchResult> {
    const {
      query: text,
      topK,
      items,
    } = await this.recall(query, 'keyword', user, signal);
    return { query: text, topK, items };
  }

  /** Internal diagnostics; public controllers expose only the filtered items. */
  async recall(
    query: SemanticSearchDto,
    route: RecallRoute,
    user?: AuthUser,
    signal?: AbortSignal,
    onlyDocumentId?: string,
  ): Promise<RecallTrace> {
    signal?.throwIfAborted();
    const started = performance.now();
    const normalizedQuery = query.query.trim();
    if (
      !normalizedQuery ||
      !Number.isInteger(query.topK) ||
      query.topK < 1 ||
      query.topK > 100
    )
      throw new BadRequestException(
        'recall requires a non-empty query and a candidate budget of 1..100',
      );
    if (route !== 'keyword' && route !== 'semantic')
      throw new BadRequestException('unsupported recall route');
    const visibilityStarted = performance.now();
    const allowedDocumentIds = user
      ? await observeAsyncStage(`recall.${route}.visibility`, () =>
          onlyDocumentId
            ? this.documentQuery
                .findPublishedByIds([onlyDocumentId], user)
                .then((rows) => rows.map((row) => row.id))
            : this.documentQuery.findVisiblePublishedIds(user),
        )
      : undefined;
    signal?.throwIfAborted();
    const timings = {
      visibilityMs: performance.now() - visibilityStarted,
      embeddingMs: 0,
      indexMs: 0,
      metadataMs: 0,
    };
    if (allowedDocumentIds?.length === 0)
      return {
        query: normalizedQuery,
        topK: query.topK,
        items: [],
        rawCandidates: [],
        eligibleCandidates: [],
        route,
        elapsedMs: performance.now() - started,
        timings,
      };
    const input = {
      topK: Math.min(query.topK * 3, 100),
      allowedDocumentIds,
    };
    let candidates: VectorChunkSearchItem[];
    if (route === 'keyword') {
      const indexStarted = performance.now();
      candidates = await observeAsyncStage('recall.keyword.index', () =>
        RecallUnavailable.fromDependency(() =>
          this.vectorIndex.searchKeywordChunks({
            ...input,
            query: normalizedQuery,
          }),
        ),
      );
      timings.indexMs = performance.now() - indexStarted;
    } else if (route === 'semantic') {
      const embeddingStarted = performance.now();
      const queryVector = await observeAsyncStage(
        'recall.semantic.embedding',
        () =>
          RecallUnavailable.fromDependency(async () => {
            const vector = await this.embedding.embedQuery(
              normalizedQuery,
              signal,
            );
            if (!vector?.length)
              throw new Error('Embedding provider returned no query vector');
            return vector;
          }),
      );
      timings.embeddingMs = performance.now() - embeddingStarted;
      signal?.throwIfAborted();
      const indexStarted = performance.now();
      candidates = await observeAsyncStage('recall.semantic.index', () =>
        RecallUnavailable.fromDependency(() =>
          this.vectorIndex.searchChunks({ ...input, queryVector }),
        ),
      );
      timings.indexMs = performance.now() - indexStarted;
    } else {
      throw new BadRequestException('unsupported recall route');
    }
    signal?.throwIfAborted();
    const metadataStarted = performance.now();
    const eligibleCandidates = await observeAsyncStage(
      `recall.${route}.metadata`,
      () =>
        this.keepPublishedCandidates(
          onlyDocumentId
            ? candidates.filter(
                (candidate) => candidate.documentId === onlyDocumentId,
              )
            : candidates,
          user,
        ),
    );
    signal?.throwIfAborted();
    timings.metadataMs = performance.now() - metadataStarted;
    return {
      query: normalizedQuery,
      topK: query.topK,
      items: eligibleCandidates.slice(0, query.topK),
      rawCandidates: candidates,
      eligibleCandidates,
      route,
      elapsedMs: performance.now() - started,
      timings,
    };
  }

  private async keepPublishedCandidates(
    candidates: VectorChunkSearchItem[],
    user?: AuthUser,
  ): Promise<SemanticSearchItem[]> {
    const items: SemanticSearchItem[] = [];
    if (!candidates.length) return items;
    const visible = await this.documentQuery.findPublishedByIds(
      candidates.map((candidate) => candidate.documentId),
      user,
    );
    const documents = new Map(
      visible.map((document) => [document.id, document]),
    );
    for (const candidate of candidates) {
      const document = documents.get(candidate.documentId);
      if (!document || document.version !== candidate.version) {
        continue;
      }

      items.push({
        ...(candidate.generation && document.contentId
          ? {
              sourceReference: {
                version: candidate.version,
                contentId: document.contentId,
                generation: candidate.generation,
                chunkIndex: candidate.chunkIndex,
              },
            }
          : {}),
        chunkId: candidate.id,
        documentId: candidate.documentId,
        documentVersion: candidate.version,
        chunkIndex: candidate.chunkIndex,
        content: candidate.content,
        score: candidate.score,
        document: {
          title: document.title,
          category: document.category,
          team: document.team,
          tags: document.tags,
        },
      });
    }

    return items;
  }
}
