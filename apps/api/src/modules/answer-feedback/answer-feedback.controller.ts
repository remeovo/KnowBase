import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { Roles } from '../common/auth/auth.decorators';
import { UserRole } from '../users/entities/user.entity';
import {
  CreateFeedbackDto,
  DiagnoseFeedbackDto,
  FeedbackQueueDto,
  VerifyFeedbackDto,
} from './answer-feedback.dto';
import { AnswerFeedbackService } from './answer-feedback.service';

@Controller('answer-feedback')
export class AnswerFeedbackController {
  constructor(private readonly feedback: AnswerFeedbackService) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() input: CreateFeedbackDto) {
    return this.feedback.create(user, input);
  }

  @Roles(UserRole.ADMIN)
  @Get()
  list(@Query() query: FeedbackQueueDto) {
    return this.feedback.page(query.offset, query.status);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/diagnosis')
  diagnose(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: DiagnoseFeedbackDto,
  ) {
    return this.feedback.diagnose(id, input);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/verification')
  verify(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() input: VerifyFeedbackDto,
  ) {
    return this.feedback.verify(id, user, input);
  }
}
