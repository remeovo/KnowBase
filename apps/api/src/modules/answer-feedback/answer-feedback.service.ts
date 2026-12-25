import { workspaceId } from '../workspaces/workspace-context';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { AnswerFeedbackReceiptService } from './answer-feedback-receipt.service';
import { AnswerFeedbackStore } from './answer-feedback.store';
import {
  CreateFeedbackDto,
  DiagnoseFeedbackDto,
  FeedbackAnswerDto,
  VerifyFeedbackDto,
} from './answer-feedback.dto';
import { FeedbackCategory, type FeedbackStatus } from './answer-feedback.types';

@Injectable()
export class AnswerFeedbackService {
  constructor(
    private readonly store: AnswerFeedbackStore,
    private readonly receipts: AnswerFeedbackReceiptService,
  ) {}

  async create(user: AuthUser, input: CreateFeedbackDto) {
    const receipt = this.receipts.read(
      input.receipt,
      user.id,
      input.question,
      workspaceId(user),
    );
    const sourceId = input.sourceId ?? '';
    if (
      (input.category === FeedbackCategory.CitationWrong && !sourceId) ||
      (sourceId &&
        !receipt.sources.some((source) => source.sourceId === sourceId))
    )
      throw new BadRequestException(
        'Feedback citation was not part of this answer',
      );
    const result = await this.store.create({
      requestId: receipt.requestId,
      reporterId: user.id,
      workspaceId: workspaceId(user),
      sourceId,
      category: input.category,
      question: input.question.trim(),
      topK: receipt.topK,
      note: input.note.trim(),
      sources: receipt.sources,
    });
    if (!result) throw new ConflictException('Feedback could not be saved');
    return result;
  }

  async addRegressionCase(user: AuthUser, input: FeedbackAnswerDto) {
    const receipt = this.receipts.read(
      input.receipt,
      user.id,
      input.question,
      workspaceId(user),
    );
    const result = await this.store.create({
      requestId: receipt.requestId,
      reporterId: user.id,
      workspaceId: workspaceId(user),
      sourceId: '',
      category: FeedbackCategory.AnswerWrong,
      question: input.question.trim(),
      topK: receipt.topK,
      note: '',
      sources: receipt.sources,
      addToRegression: true,
    });
    if (!result)
      throw new ConflictException('Regression case could not be saved');
    return result;
  }

  page(user: AuthUser, offset: number, status?: FeedbackStatus) {
    return this.store.page(workspaceId(user), offset, status);
  }

  async diagnose(id: string, user: AuthUser, input: DiagnoseFeedbackDto) {
    const result = await this.store.diagnose(
      workspaceId(user),
      id,
      input.revision,
      input.cause,
      input.repair.trim(),
      // The answer receipt and the diagnosis must use the same clock.
      new Date(),
    );
    if (!result)
      throw new ConflictException(
        'Feedback case changed, reload before editing',
      );
    return result;
  }

  async verify(id: string, user: AuthUser, input: VerifyFeedbackDto) {
    const item = await this.store.find(workspaceId(user), id);
    if (!item) throw new NotFoundException('Feedback case not found');
    if (
      !item.diagnosedAt ||
      item.verifiedAt ||
      item.revision !== input.revision
    )
      throw new ConflictException('Feedback requires an up-to-date diagnosis');
    const receipt = this.receipts.read(
      input.receipt,
      user.id,
      item.question,
      workspaceId(user),
    );
    if (
      receipt.topK !== item.topK ||
      receipt.issuedAtMs <= item.diagnosedAt.getTime() ||
      receipt.requestId === item.requestId
    )
      throw new BadRequestException(
        'Recheck must be run after diagnosis with the original question and Top K',
      );
    const result = await this.store.verify(
      workspaceId(user),
      id,
      input.revision,
      {
        requestId: receipt.requestId,
        sources: receipt.sources,
        note: input.note.trim(),
      },
    );
    if (!result)
      throw new ConflictException('Feedback case changed during recheck');
    return result;
  }
}
