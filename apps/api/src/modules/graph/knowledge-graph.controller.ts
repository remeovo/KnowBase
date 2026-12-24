import { Controller, Get, Header, Query } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { LookupGraphRouteDto } from './dto/lookup-graph-route.dto';
import { SearchGraphDto } from './dto/search-graph.dto';
import { GraphDiscoveryService } from './graph-discovery.service';
import { GraphRouteLookupService } from './graph-route-lookup.service';

@Controller('graph')
export class KnowledgeGraphController {
  constructor(
    private readonly graphQuery: GraphDiscoveryService,
    private readonly routes: GraphRouteLookupService,
  ) {}

  @Get('search')
  @Header('Cache-Control', 'private, no-store')
  search(@Query() query: SearchGraphDto, @CurrentUser() user: AuthUser) {
    return this.graphQuery.search(query, user);
  }

  @Get('route')
  @Header('Cache-Control', 'private, no-store')
  lookupRoute(
    @Query() query: LookupGraphRouteDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.routes.lookup(query, user);
  }
}
