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
  SaveWikiReviewScheduleDto,
  WikiDueReviewCursorDto,
  WikiReviewScheduleVersionDto,
} from './wiki-review-schedule.dto';
import {
  WikiReviewScheduleService,
  type WikiDueReviewPage,
  type WikiReviewScheduleContext,
} from './wiki-review-schedule.service';
import type { WikiReviewSchedule } from './wiki-review-schedule.store';

@Controller('wiki/review-schedules')
export class WikiReviewScheduleController {
  constructor(private readonly reviews: WikiReviewScheduleService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  due(
    @Query() query: WikiDueReviewCursorDto,
    @CurrentUser() user: AuthUser,
  ): Promise<WikiDueReviewPage> {
    const { afterId, afterDate } = query;
    return this.reviews.due(
      user,
      afterId && afterDate ? { pageId: afterId, dueOn: afterDate } : undefined,
    );
  }

  @Get('reminder')
  @Header('Cache-Control', 'private, no-store')
  reminder(@CurrentUser() user: AuthUser) {
    return this.reviews.reminder(user);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<WikiReviewScheduleContext> {
    return this.reviews.get(id, user);
  }

  @Post(':id/schedule')
  save(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: SaveWikiReviewScheduleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<WikiReviewSchedule> {
    return this.reviews.save(id, input, user);
  }

  @Post(':id/complete')
  complete(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: WikiReviewScheduleVersionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<WikiReviewSchedule> {
    return this.reviews.complete(id, input, user);
  }
}
