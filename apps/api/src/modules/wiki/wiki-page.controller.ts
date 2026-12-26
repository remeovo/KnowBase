import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseFilters,
} from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { AnswerFailureFilter } from '../answer/answer-failure.filter';
import type { AuthUser } from '../auth/auth.types';
import { Roles } from '../common/auth/auth.decorators';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { UserRole } from '../users/entities/user.entity';
import {
  EditWikiDraftDto,
  GenerateWikiDraftDto,
  ListWikiPagesDto,
  ListWikiRevisionsDto,
  ReadWikiPageDto,
  RebuildWikiDraftDto,
  RestoreWikiRevisionDto,
  WikiDraftDto,
  WikiStateDto,
} from './wiki-draft.dto';
import { WikiGenerationService } from './wiki-generation.service';
import { WikiPageService } from './wiki-page.service';
import { WikiRebuildService } from './wiki-rebuild.service';
import { WikiVersionService } from './wiki-version.service';
import { WikiTelemetryService } from './wiki-telemetry.service';

@Controller('wiki/pages')
export class WikiPageController {
  constructor(
    private readonly wiki: WikiPageService,
    private readonly generation: WikiGenerationService,
    private readonly versions: WikiVersionService,
    private readonly rebuilds: WikiRebuildService,
    private readonly telemetry: WikiTelemetryService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Query() query: ListWikiPagesDto, @CurrentUser() user: AuthUser) {
    return this.wiki.list(query, user);
  }

  @Post()
  create(@Body() draft: WikiDraftDto, @CurrentUser() user: AuthUser) {
    return this.wiki.create(draft, user);
  }

  @UseFilters(AnswerFailureFilter)
  @Post('generate')
  generate(
    @Body() input: GenerateWikiDraftDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.withGenerationSignal('generate', response, (signal) =>
      this.generation.generate(input, user, signal),
    );
  }

  @Get(':id/rebuild')
  @Header('Cache-Control', 'private, no-store')
  rebuildContext(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.rebuilds.prepare(id, user);
  }

  @UseFilters(AnswerFailureFilter)
  @Post(':id/rebuild')
  rebuild(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: RebuildWikiDraftDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.withGenerationSignal('rebuild', response, (signal) =>
      this.rebuilds.rebuild(id, input, user, signal),
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ReadWikiPageDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.wiki.get(id, user, query.view);
  }

  @Get(':id/versions')
  @Header('Cache-Control', 'private, no-store')
  history(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListWikiRevisionsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.wiki.history(id, user, query.before);
  }

  @Get(':id/versions/:revision')
  @Header('Cache-Control', 'private, no-store')
  revision(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('revision', ParseIntPipe) revision: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.wiki.revision(id, revision, user);
  }

  @Post(':id/edit')
  edit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: EditWikiDraftDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.versions.edit(id, input, user);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/publish')
  publish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: WikiStateDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.versions.publish(id, input.stateVersion, user);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/withdraw')
  withdraw(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: WikiStateDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.versions.withdraw(id, input.stateVersion, user);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/restore')
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: RestoreWikiRevisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.versions.restore(id, input, user);
  }

  private async withGenerationSignal<Result>(
    operation: 'generate' | 'rebuild',
    response: Response,
    run: (signal: AbortSignal) => Promise<Result>,
  ) {
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableFinished) controller.abort();
    };
    response.once('close', onClose);
    if (response.destroyed) onClose();
    try {
      return await this.telemetry.observeDraft(operation, requestId, () =>
        run(controller.signal),
      );
    } finally {
      response.off('close', onClose);
    }
  }
}
