import type {
  ChunkRange,
  WorksheetChunkSource,
} from '../chunk/chunk.types';
import type { Client, estypes } from '@elastic/elasticsearch';
import type { IndexGenerationStore } from '../../indexing/index-generation.store';
import type { ElasticsearchSchema } from './elasticsearch-schema';
import {
  KeywordPolicy,
  keywordMatch,
  reserveBodyCandidates,
} from './keyword-policy';
import type {
  KeywordChunkSearchInput,
  VectorChunkSearchInput,
  VectorChunkSearchItem,
} from './vector-index.service';

/** Both retrieval routes read the same active RAG generations and chunk bodies. */
export class ElasticsearchChunkReader {
  constructor(
    private readonly client: Client,
    private readonly index: string,
    private readonly schema: ElasticsearchSchema,
    private readonly generations: IndexGenerationStore,
    private readonly keywordAnalyzer: 'standard' | 'cjk' = 'standard',
    private readonly contextual = false,
    private readonly keywordPolicy: KeywordPolicy = 'combined',
    private readonly bodySlots = 2,
  ) {}

  async semantic(
    input: VectorChunkSearchInput,
  ): Promise<VectorChunkSearchItem[]> {
    const generations = await this.generations.active(
      'rag',
      input.allowedDocumentIds,
    );
    if (!generations.length) return [];
    await this.schema.chunks();
    const response = await this.client.search<Record<string, unknown>>({
      index: this.index,
      size: input.topK,
      knn: {
        field: 'embedding',
        query_vector: input.queryVector,
        k: input.topK,
        num_candidates: Math.max(input.topK * 10, 100),
        filter: [{ terms: { generation_id: generations } }],
      },
    });
    return this.items(response.hits.hits);
  }

  async keyword(
    input: KeywordChunkSearchInput,
  ): Promise<VectorChunkSearchItem[]> {
    const query = input.query.trim();
    if (!query) return [];
    const generations = await this.generations.active(
      'rag',
      input.allowedDocumentIds,
    );
    if (!generations.length) return [];
    await this.schema.chunks();
    const search = async (contextual: boolean) => {
      const response = await this.client.search<Record<string, unknown>>({
        index: this.index,
        size: input.topK,
        query: {
          bool: {
            must: [
              keywordMatch(
                query,
                this.keywordAnalyzer === 'cjk',
                contextual,
                this.keywordPolicy,
              ),
            ],
            filter: [{ terms: { generation_id: generations } }],
          },
        },
      });
      return this.items(response.hits.hits);
    };
    if (this.contextual && this.keywordPolicy === 'body-reserve') {
      const [body, context] = await Promise.all([search(false), search(true)]);
      return reserveBodyCandidates(body, context, input.topK, this.bodySlots);
    }
    return search(this.contextual);
  }

  async sourceEvidence(
    documentId: string,
    version: number,
    generation: string,
    chunkIndex: number,
  ): Promise<
    | {
        ranges: ChunkRange[];
        content: string;
        worksheet?: WorksheetChunkSource;
      }
    | undefined
  > {
    const id = `${documentId}:v${version}:c${chunkIndex}:${generation}`;
    const response = await this.client.search<{
      content?: string;
      ingestion?: {
        ranges?: ChunkRange[];
        worksheet?: WorksheetChunkSource;
      };
    }>({
      index: this.index,
      size: 1,
      _source: ['content', 'ingestion.ranges', 'ingestion.worksheet'],
      query: { ids: { values: [id] } },
    });
    const hit = response.hits.hits[0];
    if (hit) {
      const ranges = hit._source?.ingestion?.ranges;
      const worksheet = hit._source?.ingestion?.worksheet;
      return {
        ranges: Array.isArray(ranges) ? ranges : [],
        content: hit._source?.content ?? '',
        ...(worksheet ? { worksheet } : {}),
      };
    }
  }

  private items(
    hits: estypes.SearchHit<Record<string, unknown>>[],
  ): VectorChunkSearchItem[] {
    return hits.map((hit) => {
      const source = hit._source ?? {};
      return {
        id: String(source.id ?? hit._id),
        ...(typeof source.generation_id === 'string'
          ? { generation: source.generation_id }
          : {}),
        documentId: String(source.document_id ?? ''),
        version: Number(source.document_version ?? 0),
        chunkIndex: Number(source.chunk_index ?? 0),
        content: String(source.content ?? ''),
        score: hit._score ?? null,
      };
    });
  }
}
