import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { workspaceId } from '../workspaces/workspace-context';
import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import { EvaluationCatalogService } from './evaluation-catalog.service';
import { EvaluationGrantsService } from './evaluation-grants.service';
import { OrganizationAdminGuard } from '../workspaces/organization-admin.guard';
import { EvaluationMaintainerGuard } from './evaluation.guards';
import {
  SaveEvaluationDraftDto,
  SetEvaluationMaintainerDto,
} from './evaluation.dto';

@Controller('evaluation/files')
@UseGuards(EvaluationMaintainerGuard)
export class EvaluationFilesController {
  constructor(private readonly catalog: EvaluationCatalogService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list() {
    return this.catalog.list();
  }

  @Get(':name')
  @Header('Cache-Control', 'no-store')
  read(@CurrentUser() user: AuthUser, @Param('name') name: string) {
    return this.catalog.read(workspaceId(user), name);
  }

  @Put(':name')
  @Header('Cache-Control', 'no-store')
  save(
    @CurrentUser() user: AuthUser,
    @Param('name') name: string,
    @Body() input: SaveEvaluationDraftDto,
  ) {
    return this.catalog.save(workspaceId(user), name, input);
  }
}

@Controller('evaluation/grants')
@UseGuards(OrganizationAdminGuard)
export class EvaluationGrantsController {
  constructor(private readonly grants: EvaluationGrantsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@CurrentUser() user: AuthUser) {
    return this.grants.list(user);
  }

  @Put(':id')
  set(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: SetEvaluationMaintainerDto,
  ) {
    return this.grants.set(user, id, input.enabled);
  }
}
