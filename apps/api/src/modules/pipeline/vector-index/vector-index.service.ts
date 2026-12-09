import { ElasticsearchParentReader } from './elasticsearch-parent.reader';
import type { ParentSection } from '../chunk/parent-sections';
import { ElasticsearchShadowExporter } from '../../retrieval/milvus-shadow/elasticsearch-shadow-exporter';
import type {
  ShadowSnapshot,
  ShadowHit,
} from '../../retrieval/milvus/vector-contract';
import type { ChunkRange, WorksheetChunkSource } from '../chunk/chunk.types';
import { integerOption } from '../../ingestion/numeric-option';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, type estypes } from '@elastic/elasticsearch';
import { ElasticsearchGenerationWriter } from './elasticsearch-generation.writer';
import { ElasticsearchSchema } from './elasticsearch-schema';
import { ElasticsearchChunkReader } from './elasticsearch-chunk.reader';
import { IndexGenerationStore } from '../../indexing/index-generation.store';
import { retrievalContext } from '../chunk/retrieval-context';
import { bodySlots, keywordPolicy } from './keyword-policy';
import type { PublishedDocumentVersion } from '../../authorization/document-version-scope';

export interface SearchDocumentInput {
  id: string;
  generation: string;
  document: Record<string, unknown>;
}

export interface DocumentSearchInput {
  keyword?: string;
  category?: string;
  team?: string;
  tag?: string;
  page: number;
  pageSize: number;
  allowedDocumentIds?: string[];
  allowedDocumentScope?: readonly PublishedDocumentVersion[];
}

export interface DocumentSearchItem {
  id: string;
  title: string;
  fileName?: string;
  category?: string | null;
  team?: string | null;
  tags?: string[];
  version?: number;
  score: number | null;
  highlights: Record<string, string[]>;
}

export interface DocumentSearchResult {
  items: DocumentSearchItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface VectorChunkSearchInput {
  queryVector: number[];
  topK: number;
  allowedDocumentIds?: string[];
}

export interface KeywordChunkSearchInput {
  query: string;
  topK: number;
  allowedDocumentIds?: string[];
}

export interface VectorChunkSearchItem {
  generation?: string;
  id: string;
  documentId: string;
  version: number;
  chunkIndex: number;
  content: string;
  score: number | null;
}

export interface VectorChunkInput {
  metadata?: {
    strategy: string;
    contentHash: string;
    headingPath: string[];
    ranges: ChunkRange[];
    worksheet?: WorksheetChunkSource;
    parentSection?: ParentSection;
    parseStrategy?: string;
    embeddingFingerprint?: string;
  };
  id: string;
  documentId: string;
  version: number;
  chunkIndex: number;
  content: string;
  retrievalText?: string;
  embedding: number[];
}

@Injectable()
export class VectorIndexService implements OnModuleDestroy {
  private readonly client: Client;
  private readonly documentIndex: string;
  private readonly chunkIndex: string;
  private readonly schema: ElasticsearchSchema;
  private readonly writer: ElasticsearchGenerationWriter;
  private readonly chunks: ElasticsearchChunkReader;
  private readonly dimensions: number;

  constructor(
    config: ConfigService,
    private readonly generations: IndexGenerationStore,
  ) {
    this.client = new Client({
      node: config.get<string>('ELASTICSEARCH_NODE', 'http://localhost:19200'),
      auth: config.get<string>('ELASTICSEARCH_API_KEY')
        ? { apiKey: config.getOrThrow<string>('ELASTICSEARCH_API_KEY') }
        : config.get<string>('ELASTICSEARCH_PASSWORD')
          ? {
              username: config.get<string>('ELASTICSEARCH_USERNAME', 'elastic'),
              password: config.getOrThrow<string>('ELASTICSEARCH_PASSWORD'),
            }
          : undefined,
    });
    this.documentIndex = config.get<string>(
      'ELASTICSEARCH_DOCUMENT_INDEX',
      'kh_document',
    );
    this.chunkIndex = config.get<string>(
      'ELASTICSEARCH_CHUNK_INDEX',
      'kh_chunk',
    );
    const embeddingDimensions = Number(
      config.get<string | number>('RAG_EMBEDDING_DIMENSIONS', 768),
    );
    this.dimensions = embeddingDimensions;
    this.schema = new ElasticsearchSchema(
      this.client,
      this.documentIndex,
      this.chunkIndex,
      embeddingDimensions,
    );
    this.writer = new ElasticsearchGenerationWriter(
      this.client,
      this.documentIndex,
      this.chunkIndex,
      this.schema,
      {
        maxChunks: integerOption(config, 'ES_BULK_MAX_CHUNKS', 200),
        maxBytes: integerOption(config, 'ES_BULK_MAX_BYTES', 5242880),
      },
    );
    const keywordAnalyzer = config.get<string>('RAG_KEYWORD_ANALYZER', 'cjk');
    if (keywordAnalyzer !== 'standard' && keywordAnalyzer !== 'cjk')
      throw new Error('RAG_KEYWORD_ANALYZER must be standard or cjk');
    this.chunks = new ElasticsearchChunkReader(
      this.client,
      this.chunkIndex,
      this.schema,
      this.generations,
      keywordAnalyzer,
      retrievalContext(
        config.get<string>('RAG_RETRIEVAL_CONTEXT', 'title-heading'),
      ) !== 'body',
      keywordPolicy(config.get<string>('RAG_KEYWORD_POLICY', 'body-reserve')),
      bodySlots(config.get<string>('RAG_KEYWORD_BODY_SLOTS', '2')),
    );
  }

  exportChunks(snapshot: ShadowSnapshot, allowEmpty: boolean, spaceId: string) {
    return new ElasticsearchShadowExporter(
      this.client,
      this.chunkIndex,
      this.dimensions,
      spaceId,
    ).capture(snapshot, allowEmpty);
  }
  hydrateChunks(hits: ShadowHit[]) {
    if (!hits.length) return Promise.resolve([]);
    return new ElasticsearchShadowExporter(
      this.client,
      this.chunkIndex,
      this.dimensions,
      hits[0].embeddingSpaceId,
    ).hydrate(hits);
  }

  indexDocument(input: SearchDocumentInput): Promise<void> {
    return this.writer.indexDocument(input);
  }

  async searchDocuments(
    input: DocumentSearchInput,
  ): Promise<DocumentSearchResult> {
    const generations = await this.generations.active(
      'search',
      input.allowedDocumentIds,
      input.allowedDocumentScope,
    );
    if (!generations.length)
      return {
        items: [],
        total: 0,
        page: input.page,
        pageSize: input.pageSize,
      };
    const must = input.keyword
      ? [
          {
            multi_match: {
              query: input.keyword,
              fields: ['title^3', 'content', 'tags^2', 'category', 'team'],
              type: 'best_fields' as const,
            },
          },
        ]
      : [{ match_all: {} }];
    const filter: estypes.QueryDslQueryContainer[] = [
      { terms: { generation_id: generations } },
      { term: { status: 'PUBLISHED' } },
      ...(input.allowedDocumentIds
        ? [{ terms: { id: input.allowedDocumentIds } }]
        : []),
      ...(input.category ? [{ term: { category: input.category } }] : []),
      ...(input.team ? [{ term: { team: input.team } }] : []),
      ...(input.tag ? [{ term: { tags: input.tag } }] : []),
    ];
    const response = await this.client.search<Record<string, unknown>>({
      index: this.documentIndex,
      from: (input.page - 1) * input.pageSize,
      size: input.pageSize,
      track_total_hits: true,
      query: { bool: { must, filter } },
      ...(input.keyword
        ? {
            highlight: {
              fields: {
                title: {},
                content: { fragment_size: 180, number_of_fragments: 2 },
              },
            },
            sort: [{ _score: 'desc' }, { updatedAt: 'desc' }],
          }
        : { sort: [{ updatedAt: 'desc' }] }),
    });

    const total =
      typeof response.hits.total === 'number'
        ? response.hits.total
        : (response.hits.total?.value ?? 0);

    return {
      items: response.hits.hits.map((hit) => {
        const source = hit._source ?? {};
        return {
          id: String(source.id ?? hit._id),
          title: String(source.title ?? ''),
          fileName: this.optionalString(source.fileName),
          category: this.optionalString(source.category),
          team: this.optionalString(source.team),
          tags: Array.isArray(source.tags) ? source.tags.map(String) : [],
          version: this.optionalNumber(source.version),
          score: hit._score ?? null,
          highlights: hit.highlight ?? {},
        };
      }),
      page: input.page,
      pageSize: input.pageSize,
      total,
    };
  }

  searchChunks(
    input: VectorChunkSearchInput,
  ): Promise<VectorChunkSearchItem[]> {
    return this.chunks.semantic(input);
  }

  parentChunks(
    documentId: string,
    version: number,
    generation: string,
    chunkIndex: number,
    content: string,
  ) {
    return new ElasticsearchParentReader(this.client, this.chunkIndex).read(
      documentId,
      version,
      generation,
      chunkIndex,
      content,
    );
  }

  sourceEvidence(
    documentId: string,
    version: number,
    generation: string,
    chunkIndex: number,
  ) {
    return this.chunks.sourceEvidence(
      documentId,
      version,
      generation,
      chunkIndex,
    );
  }

  searchKeywordChunks(
    input: KeywordChunkSearchInput,
  ): Promise<VectorChunkSearchItem[]> {
    return this.chunks.keyword(input);
  }

  stageChunks(
    documentId: string,
    generation: string,
    chunks: VectorChunkInput[],
  ): Promise<void> {
    return this.writer.stageChunks(documentId, generation, chunks);
  }

  discardGeneration(
    pipeline: 'search' | 'rag',
    generation: string,
  ): Promise<void> {
    return this.writer.discardGeneration(pipeline, generation);
  }

  async deleteDocument(
    documentId: string,
    pipeline: 'search' | 'rag',
  ): Promise<void> {
    if (!(await this.generations.isDeleted(documentId, pipeline))) return;
    await this.writer.deleteDocument(documentId, pipeline);
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.close();
  }

  private optionalString(value: unknown): string | undefined {
    return value === null || value === undefined ? undefined : String(value);
  }

  private optionalNumber(value: unknown): number | undefined {
    return typeof value === 'number' ? value : undefined;
  }
}
