import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import {
  AcknowledgeWikiSourceReviewDto,
  WikiSourceReviewCursorDto,
} from './wiki-source-review.dto';
import { WikiSourceReviewService } from './wiki-source-review.service';
import type { WikiSourceReviewPage } from './wiki-source-review.store';
import { WikiTelemetryService } from './wiki-telemetry.service';

@Controller('wiki/source-reviews')
export class WikiSourceReviewController {
  constructor(
    private readonly reviews: WikiSourceReviewService,
    private readonly telemetry: WikiTelemetryService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(
    @Query() query: WikiSourceReviewCursorDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<WikiSourceReviewPage> {
    const { before, revision } = query;
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);
    return this.telemetry.observeSourceReviews(requestId, () =>
      this.reviews.list(
        user,
        before && revision ? { pageId: before, revision } : undefined,
      ),
    );
  }

  @Post(':id/acknowledge')
  acknowledge(
    @Param('id', ParseUUIDPipe) pageId: string,
    @Body() input: AcknowledgeWikiSourceReviewDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.reviews.acknowledge(pageId, input, user);
  }
}
