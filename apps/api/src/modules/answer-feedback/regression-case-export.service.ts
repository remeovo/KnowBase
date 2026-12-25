import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AnswerFeedbackStore } from './answer-feedback.store';
import type {
  PermissionRegressionExportDto,
  RegressionCaseExportDto,
} from './regression-case-export.dto';
import { permissionRegressionBundle } from './permission-regression-fixture';

@Injectable()
export class RegressionCaseExportService {
  constructor(private readonly store: AnswerFeedbackStore) {}

  private async verifiedTopK(user: AuthUser, id: string, revision: number) {
    const item = await this.store.find(workspaceId(user), id);
    if (!item) throw new NotFoundException('Feedback case not found');
    if (
      !item.regressionAddedAt ||
      !item.verifiedAt ||
      item.revision !== revision
    )
      throw new ConflictException(
        'A current verified regression case is required',
      );
    return item.topK;
  }

  async exportPermissionCases(
    id: string,
    user: AuthUser,
    input: PermissionRegressionExportDto,
  ) {
    const topK = await this.verifiedTopK(user, id, input.revision);
    this.checkQuote(input);
    return permissionRegressionBundle(input, topK);
  }

  async exportCase(id: string, user: AuthUser, input: RegressionCaseExportDto) {
    const topK = await this.verifiedTopK(user, id, input.revision);
    this.checkQuote(input);

    // Use the administrator's synthetic excerpts and neutral fixture identifiers.
    const previous = input.previousExcerpt.trim();
    const current = input.currentExcerpt.trim();
    const quote = input.quote.trim();
    if (previous.includes(quote))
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
      topK,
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

  private checkQuote(input: PermissionRegressionExportDto) {
    if (!input.currentExcerpt.trim().includes(input.quote.trim()))
      throw new BadRequestException(
        'The quote must appear in the current excerpt',
      );
  }
}
