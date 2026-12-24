import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AnswerFeedbackStore } from './answer-feedback.store';
import type { RegressionCaseExportDto } from './regression-case-export.dto';

@Injectable()
export class RegressionCaseExportService {
  constructor(private readonly store: AnswerFeedbackStore) {}

  async exportCase(id: string, input: RegressionCaseExportDto) {
    const item = await this.store.find(id);
    if (!item) throw new NotFoundException('Feedback case not found');
    if (
      !item.regressionAddedAt ||
      !item.verifiedAt ||
      item.revision !== input.revision
    )
      throw new ConflictException(
        'A current verified regression case is required',
      );

    // Use the administrator's synthetic excerpts and neutral fixture identifiers.
    const previous = input.previousExcerpt.trim();
    const current = input.currentExcerpt.trim();
    const quote = input.quote.trim();
    if (!current.includes(quote) || previous.includes(quote))
      throw new BadRequestException(
        'The quote must appear only in the current excerpt',
      );

    const team = 'fixture-team';
    const documentId = 'fixture-policy';
    const claim = {
      chunk: 'current-clause',
      text: input.expectedAnswer.trim(),
      quote,
    };
    return {
      id: `feedback-${input.slug}`,
      derivedFrom: 'verified-feedback-template',
      question: input.question.trim(),
      topK: item.topK,
      actor: { team },
      documents: [
        { id: documentId, version: 2, visibility: input.visibility, team },
      ],
      chunks: [
        {
          id: 'stale-clause',
          documentId,
          version: 1,
          content: previous,
          keyword: 10,
          semantic: 10,
        },
        {
          id: claim.chunk,
          documentId,
          version: 2,
          content: current,
          keyword: 8,
          semantic: 8,
        },
      ],
      replay: { status: 'answered', claims: [claim] },
      expected: {
        result: 'answered',
        claims: [claim],
        required: [claim.chunk],
        excluded: ['stale-clause'],
      },
    };
  }
}
