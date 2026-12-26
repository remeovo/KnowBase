import { Controller, Get, Header, Query, Res } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { LookupGraphRouteDto } from './dto/lookup-graph-route.dto';
import { SearchGraphDto } from './dto/search-graph.dto';
import { GraphDiscoveryService } from './graph-discovery.service';
import { GraphOperationTelemetry } from './graph-operation-telemetry';
import { GraphRouteLookupService } from './graph-route-lookup.service';

@Controller('graph')
export class KnowledgeGraphController {
  constructor(
    private readonly graphQuery: GraphDiscoveryService,
    private readonly routes: GraphRouteLookupService,
    private readonly telemetry: GraphOperationTelemetry,
  ) {}

  @Get('search')
  @Header('Cache-Control', 'private, no-store')
  search(
    @Query() query: SearchGraphDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);
    return this.telemetry.observe('search', requestId, () =>
      this.graphQuery.search(query, user),
    );
  }

  @Get('route')
  @Header('Cache-Control', 'private, no-store')
  lookupRoute(
    @Query() query: LookupGraphRouteDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);
    return this.telemetry.observe('route', requestId, () =>
      this.routes.lookup(query, user),
    );
  }
}
