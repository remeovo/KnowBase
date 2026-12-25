import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import type { AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import {
  DocumentReleaseIdentityDto,
  ReviewDocumentReleaseDto,
  SaveDocumentReleaseDto,
  WithdrawDocumentDto,
} from './document-release.dto';
import { DocumentReleaseQueryService } from './document-release-query.service';
import { DocumentReleaseService } from './document-release.service';

@Controller('documents')
export class DocumentReleaseController {
  constructor(
    private readonly commands: DocumentReleaseService,
    private readonly queries: DocumentReleaseQueryService,
  ) {}

  @Get('releases/pending')
  pending(@CurrentUser() user: AuthUser) {
    return this.queries.pending(user);
  }

  @Get(':id/release')
  async read(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return { release: await this.queries.read(id, user) };
  }

  @Put(':id/release')
  save(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: SaveDocumentReleaseDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.commands.save(id, input, user);
  }

  @Post(':id/release/submit')
  @HttpCode(204)
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: DocumentReleaseIdentityDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.commands.submit(id, input.contentId, user);
  }

  @Post(':id/release/review')
  @HttpCode(204)
  review(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReviewDocumentReleaseDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.commands.review(id, input, user);
  }

  @Post(':id/release/retry')
  @HttpCode(204)
  retry(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: DocumentReleaseIdentityDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.commands.retry(id, input.contentId, user);
  }

  @Post(':id/release/discard')
  @HttpCode(204)
  discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: DocumentReleaseIdentityDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.commands.discard(id, input.contentId, user);
  }

  @Post(':id/release/withdraw')
  @HttpCode(204)
  withdraw(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: WithdrawDocumentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.commands.withdraw(id, input.version, user);
  }
}
