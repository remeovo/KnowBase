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
  FeedbackAnswerDto,
  FeedbackQueueDto,
  VerifyFeedbackDto,
} from './answer-feedback.dto';
import { AnswerFeedbackService } from './answer-feedback.service';
import {
  PermissionRegressionExportDto,
  RegressionCaseExportDto,
} from './regression-case-export.dto';
import { RegressionCaseExportService } from './regression-case-export.service';

@Controller('answer-feedback')
export class AnswerFeedbackController {
  constructor(
    private readonly feedback: AnswerFeedbackService,
    private readonly regression: RegressionCaseExportService,
  ) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() input: CreateFeedbackDto) {
    return this.feedback.create(user, input);
  }

  @Post('regression')
  addRegressionCase(
    @CurrentUser() user: AuthUser,
    @Body() input: FeedbackAnswerDto,
  ) {
    return this.feedback.addRegressionCase(user, input);
  }

  @Roles(UserRole.ADMIN)
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: FeedbackQueueDto) {
    return this.feedback.page(user, query.offset, query.status);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/regression-case')
  exportRegressionCase(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() input: RegressionCaseExportDto,
  ) {
    return this.regression.exportCase(id, user, input);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/permission-regression')
  exportPermissionRegression(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() input: PermissionRegressionExportDto,
  ) {
    return this.regression.exportPermissionCases(id, user, input);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/diagnosis')
  diagnose(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() input: DiagnoseFeedbackDto,
  ) {
    return this.feedback.diagnose(id, user, input);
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
