import { workspaceId } from '../workspaces/workspace-context';
import {
  Body,
  Controller,
  Optional,
  Post,
  Res,
  UseFilters,
} from '@nestjs/common';
import { AnswerFeedbackReceiptService } from '../answer-feedback/answer-feedback-receipt.service';
import { randomUUID } from 'node:crypto';
import { Response } from 'express';
import { AnswerQuestionDto } from './dto/answer-question.dto';
import { AnswerService } from './answer.service';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { AnswerFailureFilter } from './answer-failure.filter';
import { AuthUser } from '../auth/auth.types';
import { AnswerRequestBudgetService } from './answer-request-budget.service';

@UseFilters(AnswerFailureFilter)
@Controller('rag')
export class AnswerController {
  constructor(
    private readonly answerService: AnswerService,
    private readonly requestBudget: AnswerRequestBudgetService,
    @Optional() private readonly feedback?: AnswerFeedbackReceiptService,
  ) {}

  @Post('answer')
  async answer(
    @Body() query: AnswerQuestionDto,
    @CurrentUser() user: AuthUser,
    @Res() response: Response,
  ) {
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);
    const cancellation = new AbortController();
    // Response close also fires after success; only an unfinished response means
    // the caller left. Request close fires when its body is consumed, too early.
    const onClose = () => {
      if (!response.writableFinished) cancellation.abort();
    };
    response.once('close', onClose);
    if (response.destroyed) onClose();
    try {
      if (!cancellation.signal.aborted)
        await this.requestBudget.reserve(user.id, workspaceId(user));
      return await this.answerService.answer(
        query,
        user,
        requestId,
        cancellation.signal,
        (result) => {
          const feedbackReceipt = this.feedback?.issue(
            user.id,
            requestId,
            query.topK,
            result,
            workspaceId(user),
          );
          response
            .status(201)
            .json(feedbackReceipt ? { ...result, feedbackReceipt } : result);
        },
      );
    } finally {
      response.off('close', onClose);
    }
  }
}
