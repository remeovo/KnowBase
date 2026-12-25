import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthUser } from '../auth/auth.types';
import { routeFacts } from '../pipeline/kg/route-facts';
import { RecallUnavailable } from '../rag/recall-unavailable';
import { withRecallDeadline } from '../search/recall-deadline';
import { DirectedRouteEvidenceService } from './directed-route-evidence.service';
import type { DiscoveryRouteProofReads } from './discovery-route-proof-reads';
import type { LookupGraphRouteDto } from './dto/lookup-graph-route.dto';

@Injectable()
export class GraphRouteLookupService {
  constructor(
    private readonly config: ConfigService,
    private readonly evidence: DirectedRouteEvidenceService,
  ) {}

  async lookup(request: LookupGraphRouteDto, user: AuthUser) {
    if (this.config.get('GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED', 'true') !== 'true')
      throw new NotFoundException();
    const { fromId, toId } = request;
    const namespace = fromId.split('.')[0];
    if (fromId === toId || toId.split('.')[0] !== namespace)
      throw new BadRequestException(
        'Route endpoints must differ and share a namespace',
      );
    return withRecallDeadline((signal) =>
      RecallUnavailable.fromDependency(() => this.read(request, user, signal)),
    );
  }

  async read(
    { fromId, toId, kind }: LookupGraphRouteDto,
    user: AuthUser,
    signal: AbortSignal,
    proof?: DiscoveryRouteProofReads,
  ) {
    const request = { fromId, toId, kind };
    const evidence = await this.evidence.readDeclared(
      fromId,
      toId,
      kind,
      user,
      signal,
      proof,
    );
    const hops = [];
    const visited = new Set([fromId]);
    let next = fromId;
    for (const { edge, source, support } of evidence) {
      const fact = routeFacts(source.content).find(
        (declaration) => declaration.quote === edge.quote,
      );
      if (
        !support ||
        !fact ||
        fact.kind !== kind ||
        fact.fromId !== next ||
        visited.has(fact.toId)
      )
        return { ...request, hops: [] };
      next = fact.toId;
      visited.add(next);
      hops.push({
        fromId: fact.fromId,
        toId: fact.toId,
        quote: fact.quote,
        documentId: source.documentId,
        title: source.title,
        sourceReference: source.sourceReference,
        support,
      });
    }
    return { ...request, hops: next === toId ? hops : [] };
  }
}
