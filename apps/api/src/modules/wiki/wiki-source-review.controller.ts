import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import {
  AcknowledgeWikiSourceReviewDto,
  WikiSourceReviewCursorDto,
} from './wiki-source-review.dto';
import { WikiSourceReviewService } from './wiki-source-review.service';
import type { WikiSourceReviewPage } from './wiki-source-review.store';

@Controller('wiki/source-reviews')
export class WikiSourceReviewController {
  constructor(private readonly reviews: WikiSourceReviewService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(
    @Query() query: WikiSourceReviewCursorDto,
    @CurrentUser() user: AuthUser,
  ): Promise<WikiSourceReviewPage> {
    const { before, revision } = query;
    return this.reviews.list(
      user,
      before && revision ? { pageId: before, revision } : undefined,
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
