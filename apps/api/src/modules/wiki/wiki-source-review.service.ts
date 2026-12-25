import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import type { AcknowledgeWikiSourceReviewDto } from './wiki-source-review.dto';
import {
  WikiSourceReviewStore,
  type WikiSourceReviewCursor,
  type WikiSourceReviewPage,
} from './wiki-source-review.store';

@Injectable()
export class WikiSourceReviewService {
  constructor(private readonly reviews: WikiSourceReviewStore) {}

  async list(
    user: AuthUser,
    before?: WikiSourceReviewCursor,
  ): Promise<WikiSourceReviewPage> {
    const { candidates, next } = await this.reviews.list(user, before);
    return {
      items: candidates.map(
        ({ pageId, revision, view, reasons, fingerprint }) => ({
          pageId,
          revision,
          view,
          reasons,
          fingerprint,
        }),
      ),
      next,
    };
  }

  async acknowledge(
    pageId: string,
    input: AcknowledgeWikiSourceReviewDto,
    user: AuthUser,
  ) {
    const task = await this.reviews.find(user, pageId, input.revision);
    if (!task) throw new NotFoundException();
    if (
      task.fingerprint !== input.fingerprint ||
      !(await this.reviews.acknowledge(task, user.id))
    )
      throw new ConflictException('Wiki changed; reload before continuing');
    return { status: 'acknowledged' as const };
  }
}
