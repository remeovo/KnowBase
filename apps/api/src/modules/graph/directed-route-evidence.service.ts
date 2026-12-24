import { Injectable } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { DocumentQueryService } from '../documents/document-query.service';
import { IndexGenerationStore } from '../indexing/index-generation.store';
import { DirectedRouteEdge } from '../pipeline/kg/directed-route.reader';
import { GraphIndexService } from '../pipeline/kg/graph-index.service';
import { routeFacts, type DeclaredRouteKind } from '../pipeline/kg/route-facts';
import {
  hasUniqueRouteSupport,
  routeSupportProse,
} from '../pipeline/kg/route-support';
import { VectorIndexService } from '../pipeline/vector-index/vector-index.service';
import type { SourceReference } from '../rag/source-reference';
import type { HybridSearchItem } from '../search/hybrid-search.service';
import type { DiscoveryRouteProofReads } from './discovery-route-proof-reads';

type RouteSource = HybridSearchItem & {
  content: string;
  sourceReference: SourceReference;
};

async function readTogether<Items extends unknown[]>(
  reads: [...{ [Index in keyof Items]: Promise<Items[Index]> }],
): Promise<Items> {
  return (await Promise.allSettled(reads)).map((read) => {
    if (read.status === 'rejected') throw read.reason;
    return read.value;
  }) as Items;
}

function routeChunkIndex(
  edge: DirectedRouteEdge,
  chunkId: string,
): number | null {
  const prefix = `${edge.documentId}:v${edge.version}:c`;
  const suffix = `:${edge.generation}`;
  if (!chunkId.startsWith(prefix) || !chunkId.endsWith(suffix)) return null;
  const index = chunkId.slice(prefix.length, -suffix.length);
  if (!/^\d+$/u.test(index) || !Number.isSafeInteger(Number(index)))
    return null;
  return Number(index);
}

export function routeEndpoints(question: string): [string, string] | null {
  if (
    !/路径|链路|流转|转发|归档|\broute\b/iu.test(question) ||
    question.length > 300
  )
    return null;
  const matches = [
    ...question.matchAll(
      /(?<![A-Za-z0-9_.-])([A-Za-z][A-Za-z0-9_.-]{0,63})\s*(?:到|→|->|\bto\b)\s*([A-Za-z][A-Za-z0-9_.-]{0,63})(?![A-Za-z0-9_.-])/giu,
    ),
  ];
  if (matches.length !== 1) return null;
  const [, from, to] = matches[0];
  return from.toLowerCase() === to.toLowerCase()
    ? null
    : [from.toLowerCase(), to.toLowerCase()];
}

@Injectable()
export class DirectedRouteEvidenceService {
  constructor(
    private readonly documents: DocumentQueryService,
    private readonly graph: GraphIndexService,
    private readonly generations: IndexGenerationStore,
    private readonly vector: VectorIndexService,
  ) {}

  async read(
    question: string,
    user: AuthUser,
    signal?: AbortSignal,
  ): Promise<HybridSearchItem[]> {
    const endpoints = routeEndpoints(question);
    if (!endpoints) return [];
    const available = await this.readPath(...endpoints, user, { signal });
    const sourceRevisions = available.flatMap(
      ({ source }) => source.sourceRevisions ?? [],
    );
    const sourceIndexRevisions = available.flatMap(
      ({ source }) => source.sourceIndexRevisions ?? [],
    );
    return available.map(({ source }) => ({
      ...source,
      sourceRevisions,
      sourceIndexRevisions,
    }));
  }

  async readDeclared(
    from: string,
    to: string,
    kind: DeclaredRouteKind,
    user: AuthUser,
    signal: AbortSignal,
    proof?: DiscoveryRouteProofReads,
  ) {
    return this.readPath(
      from,
      to,
      user,
      {
        signal,
        kinds: [kind],
        matchById: true,
      },
      proof,
    );
  }

  private async readPath(
    from: string,
    to: string,
    user: AuthUser,
    options: NonNullable<Parameters<GraphIndexService['directedRoutes']>[3]>,
    proof?: DiscoveryRouteProofReads,
  ) {
    const { signal } = options;
    signal?.throwIfAborted();
    const scope =
      proof?.scope ?? (await this.documents.findVisiblePublishedScope(user));
    signal?.throwIfAborted();
    const paths = await this.graph.directedRoutes(
      from,
      to,
      scope,
      proof
        ? {
            ...options,
            resolveActiveGenerations: (read) => proof.kgGenerations(read),
          }
        : options,
    );
    signal?.throwIfAborted();
    if (paths.length !== 1 || !paths[0].length || paths[0].length > 3)
      return [];
    const items = await readTogether(
      paths[0].map(async (edge) => {
        const source = await this.readEdge(edge, user, signal, proof);
        if (!source) return null;
        if (!options.matchById) return { edge, source, support: null };
        const support = await this.readSupport(edge, source, signal, proof);
        return support && { edge, source, support };
      }),
    );
    signal?.throwIfAborted();
    const complete = items.filter((item) => item !== null);
    if (complete.length !== items.length) return [];
    const current = await readTogether(
      complete.map(({ edge, source }) =>
        this.isCurrent(edge, source.sourceReference, user),
      ),
    );
    signal?.throwIfAborted();
    return current.every(Boolean) ? complete : [];
  }

  private async readEdge(
    edge: DirectedRouteEdge,
    user: AuthUser,
    signal?: AbortSignal,
    proof?: DiscoveryRouteProofReads,
  ): Promise<RouteSource | null> {
    const { documentId, version, generation } = edge;
    const chunkIndex = routeChunkIndex(edge, edge.chunkId);
    if (chunkIndex === null) return null;
    const readDocument = () =>
      this.documents.findPublishedByIds([documentId], user);
    const [document] = await (proof?.document(
      documentId,
      version,
      readDocument,
    ) ?? readDocument());
    signal?.throwIfAborted();
    if (!document?.contentId || document.version !== version) return null;
    const scope = [{ documentId, version }];
    const readHead = () => this.generations.active('rag', [documentId], scope);
    const [ragGeneration] = await (proof?.ragHead(
      documentId,
      version,
      readHead,
    ) ?? readHead());
    signal?.throwIfAborted();
    if (!ragGeneration) return null;
    const source = await this.readChunk(
      documentId,
      version,
      ragGeneration,
      chunkIndex,
      proof,
    );
    signal?.throwIfAborted();
    if (!source) return null;
    const backed = edge.quote.startsWith('Route:')
      ? routeFacts(source.content).some(({ quote }) => quote === edge.quote)
      : source.content.split('\n').some((line) => line.trim() === edge.quote);
    if (!backed) return null;
    return {
      documentId,
      documentVersion: version,
      sourceReference: {
        version,
        generation: ragGeneration,
        chunkIndex,
        contentId: document.contentId,
      },
      sourceRevisions: scope,
      directedRouteQuotes: [edge.quote],
      sourceIndexRevisions: [
        { documentId, version, pipeline: 'kg', generation },
        {
          documentId,
          version,
          pipeline: 'rag',
          generation: ragGeneration,
        },
      ],
      chunkId: `${documentId}:v${version}:c${chunkIndex}:${ragGeneration}`,
      chunkIndex,
      title: document.title,
      content: source.content,
      category: document.category,
      team: document.team,
      tags: document.tags ?? [],
      score: 0,
      rerankScore: 0,
      keywordScore: null,
      semanticScore: null,
      sources: ['semantic'],
    };
  }

  private async readSupport(
    edge: DirectedRouteEdge,
    source: RouteSource,
    signal?: AbortSignal,
    proof?: DiscoveryRouteProofReads,
  ) {
    const { supportChunkId, supportQuote, documentId, version } = edge;
    if (!supportChunkId || !supportQuote) return null;
    const chunkIndex = routeChunkIndex(edge, supportChunkId);
    if (
      chunkIndex === null ||
      !routeFacts(source.content).some(
        (fact) =>
          fact.quote === edge.quote && fact.supportQuote === supportQuote,
      )
    )
      return null;
    const reference = { ...source.sourceReference, chunkIndex };
    signal?.throwIfAborted();
    const content =
      chunkIndex === source.sourceReference.chunkIndex
        ? source.content
        : (
            await this.readChunk(
              documentId,
              version,
              reference.generation,
              chunkIndex,
              proof,
            )
          )?.content;
    signal?.throwIfAborted();
    if (
      !content ||
      !hasUniqueRouteSupport(routeSupportProse(content), supportQuote)
    )
      return null;
    return { quote: supportQuote, sourceReference: reference };
  }

  private readChunk(
    documentId: string,
    version: number,
    generation: string,
    chunkIndex: number,
    proof?: DiscoveryRouteProofReads,
  ) {
    const read = () =>
      this.vector.sourceEvidence(documentId, version, generation, chunkIndex);
    return (
      proof?.chunk(documentId, version, generation, chunkIndex, read) ?? read()
    );
  }

  private async isCurrent(
    { documentId, version, generation }: DirectedRouteEdge,
    source: SourceReference,
    user: AuthUser,
  ): Promise<boolean> {
    const ids = [documentId];
    const scope = [{ documentId, version }];
    const [[document], graph, rag] = await readTogether([
      this.documents.findPublishedByIds(ids, user),
      this.generations.active('kg', ids, scope),
      this.generations.active('rag', ids, scope),
    ]);
    return (
      document?.contentId === source.contentId &&
      document.version === version &&
      graph.includes(generation) &&
      rag.includes(source.generation)
    );
  }
}
