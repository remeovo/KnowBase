import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthUser } from '../auth/auth.types';
import { DocumentQueryService } from '../documents/document-query.service';
import {
  GraphIndexService,
  type GraphSearchPath,
} from '../pipeline/kg/graph-index.service';
import type { SearchGraphDto } from './dto/search-graph.dto';
import { DiscoveryRouteProofReads } from './discovery-route-proof-reads';
import { GraphReviewAdmission } from './graph-review-admission';
import { mergeGraphDiscovery, routeSearchPath } from './graph-route-discovery';
import { GraphRouteLookupService } from './graph-route-lookup.service';
import { KnowledgeGraphQueryService } from './knowledge-graph-query.service';

const reviewTimeoutMs = 1800;
const proofReserveMs = 300;
const startupWarmupMs = 6500;

@Injectable()
export class GraphDiscoveryService implements OnApplicationBootstrap {
  private readonly logger = new Logger(GraphDiscoveryService.name);
  private readonly admission = new GraphReviewAdmission();
  private readonly counts = {
    reviewDeadline: 0,
    reviewFailure: 0,
    candidateFailure: 0,
  };

  constructor(
    private readonly config: ConfigService,
    private readonly legacy: KnowledgeGraphQueryService,
    private readonly documents: DocumentQueryService,
    private readonly graph: GraphIndexService,
    private readonly routes: GraphRouteLookupService,
  ) {}

  reviewStats() {
    return { ...this.admission.snapshot(), ...this.counts };
  }

  async onApplicationBootstrap() {
    if (!this.enabled()) return;
    const deadline = performance.now() + startupWarmupMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.graph.warmDeclaredNeighborhood(deadline),
        new Promise<never>((_, reject) => {
          timer = setTimeout(reject, startupWarmupMs);
        }),
      ]);
    } catch {
      this.logger.warn('Graph search plan warmup did not complete at startup');
    } finally {
      clearTimeout(timer);
    }
  }

  private enabled() {
    return (
      this.config.get('GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED', 'true') === 'true'
    );
  }

  async search(query: SearchGraphDto, user: AuthUser) {
    const result = await this.searchPaths(query, user);
    if (!result.items.length) return result;

    // The two lookups can finish at different times. Recheck at delivery.
    const visible = await this.documents.findPublishedByIds(
      result.items.flatMap(({ relations }) =>
        relations.map(({ documentId }) => documentId),
      ),
      user,
    );
    const versions = new Map(visible.map(({ id, version }) => [id, version]));
    const items = result.items.filter(
      ({ relations }) =>
        relations.length > 0 &&
        relations.every(({ documentId, documentVersion }) => {
          const version = versions.get(documentId);
          return version !== undefined && version === documentVersion;
        }),
    );
    return { ...result, items };
  }

  private async searchPaths(query: SearchGraphDto, user: AuthUser) {
    const related = this.legacy.search(query, user);
    const text = query.query.trim().toLowerCase();
    if (!this.enabled() || !text || text.length > 81) return related;
    const controller = new AbortController();
    const completed: GraphSearchPath[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopReview = () => {
      clearTimeout(timer);
      controller.abort();
    };
    let started = false;
    try {
      const discoveryDeadline =
        performance.now() + reviewTimeoutMs - proofReserveMs;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (started) this.counts.reviewDeadline++;
          resolve();
        }, reviewTimeoutMs);
      });
      const review = this.admission
        .acquire(controller.signal)
        .then(async (release) => {
          if (!release) return;
          try {
            controller.signal.throwIfAborted();
            started = true;
            await this.collectReviewed(
              text,
              query.maxHops,
              user,
              controller.signal,
              discoveryDeadline,
              completed,
            );
          } catch {
            if (!controller.signal.aborted) this.counts.reviewFailure++;
          } finally {
            release();
          }
        });
      const [base, additional] = await Promise.all([
        related,
        Promise.race([review, deadline]).then(() => {
          stopReview();
          return completed.flat();
        }),
      ]);
      return {
        ...base,
        items: mergeGraphDiscovery(base.items, additional, query.limit),
      };
    } finally {
      stopReview();
    }
  }

  private async collectReviewed(
    query: string,
    maxHops: number,
    user: AuthUser,
    signal: AbortSignal,
    discoveryDeadline: number,
    completed: GraphSearchPath[],
  ) {
    const scope = await this.documents.findVisiblePublishedScope(user);
    signal.throwIfAborted();
    const candidates = await this.graph.declaredNeighborhood(
      query,
      maxHops,
      scope,
      signal,
      discoveryDeadline,
    );
    signal.throwIfAborted();
    if (!candidates.length) return;
    const routeScope = await this.documents.findVisiblePublishedScope(user);
    signal.throwIfAborted();
    const proof = new DiscoveryRouteProofReads(routeScope);
    const outcomes = await Promise.allSettled(
      candidates.map(async ({ seedId, ...request }, index) => {
        const route = await this.routes.read(request, user, signal, proof);
        signal.throwIfAborted();
        const path = routeSearchPath(
          { seedId, ...request },
          route,
          maxHops,
          query,
        );
        if (path) completed[index] = path;
      }),
    );
    if (!signal.aborted)
      this.counts.candidateFailure += outcomes.filter(
        ({ status }) => status === 'rejected',
      ).length;
  }
}
