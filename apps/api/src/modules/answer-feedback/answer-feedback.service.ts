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
  VerifyFeedbackDto,
} from './answer-feedback.dto';
import {
  FeedbackCategory,
  type FeedbackStatus,
} from './answer-feedback.types';

@Injectable()
export class AnswerFeedbackService {
  constructor(
    private readonly store: AnswerFeedbackStore,
    private readonly receipts: AnswerFeedbackReceiptService,
  ) {}

  create(user: AuthUser, input: CreateFeedbackDto) {
    const receipt = this.receipts.read(
      input.receipt,
      user.id,
      input.question,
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
    return this.store.create({
      requestId: receipt.requestId,
      reporterId: user.id,
      sourceId,
      category: input.category,
      question: input.question.trim(),
      topK: receipt.topK,
      note: input.note.trim(),
      sources: receipt.sources,
    });
  }

  page(offset: number, status?: FeedbackStatus) {
    return this.store.page(offset, status);
  }

  async diagnose(id: string, input: DiagnoseFeedbackDto) {
    const result = await this.store.diagnose(
      id,
      input.revision,
      input.cause,
      input.repair.trim(),
    );
    if (!result)
      throw new ConflictException(
        'Feedback case changed, reload before editing',
      );
    return result;
  }

  async verify(id: string, user: AuthUser, input: VerifyFeedbackDto) {
    const item = await this.store.find(id);
    if (!item) throw new NotFoundException('Feedback case not found');
    if (
      !item.diagnosedAt ||
      item.verifiedAt ||
      item.revision !== input.revision
    )
      throw new ConflictException(
        'Feedback requires an up-to-date diagnosis',
      );
    const receipt = this.receipts.read(
      input.receipt,
      user.id,
      item.question,
    );
    if (
      receipt.topK !== item.topK ||
      receipt.issuedAtMs < item.diagnosedAt.getTime() ||
      receipt.requestId === item.requestId
    )
      throw new BadRequestException(
        'Recheck must be run after diagnosis with the original question and Top K',
      );
    const result = await this.store.verify(id, input.revision, {
      requestId: receipt.requestId,
      sources: receipt.sources,
      note: input.note.trim(),
    });
    if (!result)
      throw new ConflictException('Feedback case changed during recheck');
    return result;
  }
}
