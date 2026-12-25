import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import neo4j, { type Driver } from 'neo4j-driver';
import { GraphGenerationWriter } from './graph-generation.writer';
import { IndexGenerationStore } from '../../indexing/index-generation.store';
import type { PublishedDocumentVersion } from '../../authorization/document-version-scope';
import { readDirectedRoutes } from './directed-route.reader';
import {
  readDeclaredNeighborhood,
  warmDeclaredNeighborhood,
} from './declared-neighborhood.reader';
import type { SourceReference } from '../../rag/source-reference';

export interface GraphMentionInput {
  chunkId: string;
  entityKey: string;
}

export interface GraphSearchInput {
  query: string;
  allowedDocumentIds: string[];
  allowedDocumentScope?: readonly PublishedDocumentVersion[];
  maxHops: number;
  limit: number;
}

export interface GraphSearchPath {
  seed: { key: string; name: string; type: string };
  entities: Array<{ key: string; name: string; type: string }>;
  relations: Array<{
    key: string;
    type: string;
    documentId: string;
    chunkId: string;
    documentVersion: number;
    source?: { quote: string; reference: SourceReference };
  }>;
}

@Injectable()
export class GraphIndexService implements OnModuleDestroy {
  private readonly driver: Driver;
  private readonly writer: GraphGenerationWriter;

  constructor(
    config: ConfigService,
    private readonly generations: IndexGenerationStore,
  ) {
    this.driver = neo4j.driver(
      config.get<string>('NEO4J_URI', 'bolt://localhost:17687'),
      neo4j.auth.basic(
        config.get<string>('NEO4J_USER', 'neo4j'),
        config.get<string>('NEO4J_PASSWORD', 'knowbase'),
      ),
    );
    this.writer = new GraphGenerationWriter(this.driver);
  }

  stageDocument(
    ...args: Parameters<GraphGenerationWriter['stageDocument']>
  ): Promise<void> {
    return this.writer.stageDocument(...args);
  }

  async deleteDocument(documentId: string): Promise<void> {
    if (!(await this.generations.isDeleted(documentId, 'kg'))) return;
    await this.writer.remove(documentId);
  }

  async discardGeneration(
    documentId: string,
    generation: string,
  ): Promise<void> {
    await this.writer.remove(documentId, generation);
  }

  async searchRelated(input: GraphSearchInput): Promise<GraphSearchPath[]> {
    if (!input.allowedDocumentIds.length) return [];
    const generations = await this.generations.active(
      'kg',
      input.allowedDocumentIds,
      input.allowedDocumentScope,
    );
    if (!generations.length) return [];
    const maxHops = Math.min(Math.max(Math.trunc(input.maxHops), 1), 3);
    const session = this.driver.session();
    try {
      const result = await session.executeRead((transaction) =>
        transaction.run(
          `MATCH (seed:KnowledgeEntity)
         WHERE toLower(seed.name) CONTAINS toLower($query)
           AND EXISTS {
             MATCH (seed)<-[:MENTIONS]-(seedChunk:DocumentChunk)
             WHERE seedChunk.documentId IN $allowedDocumentIds
               AND seedChunk.generationId IN $generations
           }
         MATCH path=(seed)-[:RELATED_TO*1..${maxHops}]-(related:KnowledgeEntity)
         WHERE ALL(relation IN relationships(path)
           WHERE relation.documentId IN $allowedDocumentIds AND relation.generationId IN $generations)
         RETURN
           {key: seed.key, name: seed.name, type: seed.type} AS seed,
           [node IN nodes(path) | {key: node.key, name: node.name, type: node.type}] AS entities,
           [relation IN relationships(path) | {
             key: relation.key,
             type: relation.type,
             documentId: relation.documentId,
             chunkId: relation.chunkId,
             documentVersion: head([(document:KnowledgeDocument)-[:HAS_CHUNK]->(chunk:DocumentChunk)
               WHERE chunk.id = relation.chunkId AND chunk.generationId = relation.generationId
                 AND chunk.documentId = relation.documentId | toFloat(chunk.version)])
           }] AS relations
         ORDER BY length(path)
         LIMIT $limit`,
          {
            query: input.query,
            allowedDocumentIds: input.allowedDocumentIds,
            generations,
            limit: neo4j.int(input.limit),
          },
        ),
      );
      return result.records.map((record) => ({
        seed: record.get('seed'),
        entities: record.get('entities'),
        relations: record.get('relations'),
      }));
    } finally {
      await session.close();
    }
  }

  async directedRoutes(
    from: string,
    to: string,
    scope: PublishedDocumentVersion[],
    {
      kinds,
      signal,
      matchById,
      resolveActiveGenerations,
    }: {
      kinds?: readonly string[];
      signal?: AbortSignal;
      matchById?: boolean;
      resolveActiveGenerations?: (
        read: () => Promise<string[]>,
      ) => Promise<string[]>;
    } = {},
  ) {
    signal?.throwIfAborted();
    const documentIds = scope.map((item) => item.documentId);
    const readActive = () => this.generations.active('kg', documentIds, scope);
    const generations = await (resolveActiveGenerations?.(readActive) ??
      readActive());
    signal?.throwIfAborted();
    if (!generations.length) return [];
    return readDirectedRoutes(
      this.driver,
      from,
      to,
      { documentIds, generations },
      kinds,
      matchById,
    );
  }

  async declaredNeighborhood(
    query: string,
    maxHops: number,
    scope: PublishedDocumentVersion[],
    signal: AbortSignal,
    deadline: number,
  ) {
    signal.throwIfAborted();
    if (!scope.length) return [];
    const documentIds = scope.map(({ documentId }) => documentId);
    const generations = await this.generations.active('kg', documentIds, scope);
    signal.throwIfAborted();
    const timeoutMs = Math.floor(deadline - performance.now());
    if (!generations.length || timeoutMs < 1) return [];
    return readDeclaredNeighborhood(
      this.driver,
      query,
      maxHops,
      { documentIds, generations },
      timeoutMs,
    );
  }

  warmDeclaredNeighborhood(deadline: number) {
    return warmDeclaredNeighborhood(this.driver, deadline);
  }

  async onModuleDestroy(): Promise<void> {
    await this.driver.close();
  }
}
