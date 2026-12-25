import {
  observeAsyncStage,
  observeSyncStage,
} from '../observability/answer-telemetry';
import { Injectable, Logger } from '@nestjs/common';
import { RagQueryService } from '../rag/rag-query.service';
import { RecallUnavailable } from '../rag/recall-unavailable';
import { HybridRerankService } from '../retrieval/rerank/hybrid-rerank.service';
import {
  hybridCandidateCount,
  mergeChunkCandidates,
} from './hybrid-candidates';
import { HybridSearchDto } from './dto/hybrid-search.dto';
import { AuthUser } from '../auth/auth.types';
import { withRecallDeadline } from './recall-deadline';

import type { SourceReference } from '../rag/source-reference';

export interface SourceIndexRevision {
  documentId: string;
  version: number;
  pipeline: 'rag' | 'kg';
  generation: string;
}

export type HybridSearchSource = 'keyword' | 'semantic' | 'graph';

export interface HybridSearchItem {
  contextOrigin?: {
    kind: 'parent-neighbor';
    anchorChunkId: string;
    parentSectionId: string;
  };
  documentId: string;
  documentVersion?: number;
  sourceReference?: SourceReference;
  sourceRevisions?: Array<{ documentId: string; version: number }>;
  sourceIndexRevisions?: SourceIndexRevision[];
  directedRouteQuotes?: string[];
  chunkId?: string;
  chunkIndex?: number;
  title: string;
  content?: string;
  category: string | null;
  team: string | null;
  tags: string[];
  score: number;
  keywordScore: number | null;
  semanticScore: number | null;
  sources: HybridSearchSource[];
  rerankScore: number;
}

export interface HybridSearchResult {
  query: string;
  topK: number;
  items: HybridSearchItem[];
}

@Injectable()
export class HybridSearchService {
  private readonly logger = new Logger(HybridSearchService.name);

  constructor(
    private readonly ragQuery: RagQueryService,
    private readonly rerank: HybridRerankService,
  ) {}

  async search(
    query: HybridSearchDto,
    user?: AuthUser,
  ): Promise<HybridSearchResult> {
    const normalizedQuery = query.query.trim();
    const input = {
      query: normalizedQuery,
      topK: hybridCandidateCount(query.topK),
    };
    const [keywordResult, semanticResult] = await Promise.all([
      observeAsyncStage('recall.keyword', () =>
        withRecallDeadline((signal) =>
          this.ragQuery.searchKeywordChunks(input, user, signal),
        ),
      ).catch(ignoreUnavailableRoute),
      observeAsyncStage('recall.semantic', () =>
        withRecallDeadline((signal) =>
          this.ragQuery.search(input, user, signal),
        ),
      ).catch(ignoreUnavailableRoute),
    ]);
    let candidates = observeSyncStage('recall.merge', () =>
      mergeChunkCandidates(
        keywordResult?.items ?? [],
        semanticResult?.items ?? [],
      ),
    );
    if (!keywordResult || !semanticResult) {
      candidates = candidates.filter((item) => item.content?.trim());
      if (!candidates.length) throw new RecallUnavailable();
      const unavailableRoute = keywordResult ? 'semantic' : 'keyword';
      this.logger.warn(
        `Recall route unavailable: ${unavailableRoute}; using the other route`,
      );
    }
    const reranked = await observeAsyncStage('rerank.total', () =>
      this.rerank.rerank(normalizedQuery, candidates, {
        topK: query.topK,
      }),
    );

    return {
      query: normalizedQuery,
      topK: query.topK,
      items: reranked,
    };
  }
}

function ignoreUnavailableRoute(error: unknown): undefined {
  if (error instanceof RecallUnavailable) return undefined;
  throw error;
}
