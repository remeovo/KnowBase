import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import { canEditWiki } from './wiki-page.service';
import { WikiPageStore } from './wiki-page.store';
import type {
  SaveWikiReviewScheduleDto,
  WikiReviewScheduleVersionDto,
} from './wiki-review-schedule.dto';
import {
  WikiReviewScheduleStore,
  type WikiDueReviewCandidate,
  type WikiDueReviewCursor,
  type WikiReviewSchedule,
} from './wiki-review-schedule.store';
import { WikiSourcesService } from './wiki-sources.service';

const pageSize = 8;

export function wikiReviewDay(now = new Date()) {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

export interface WikiReviewScheduleContext extends WikiReviewSchedule {
  stateVersion: number;
  revision: number;
  today: string;
}

export interface WikiDueReviewPage {
  items: Array<WikiDueReviewCursor & { revision: number; title: string }>;
  next: WikiDueReviewCursor | null;
  today: string;
}

@Injectable()
export class WikiReviewScheduleService {
  constructor(
    private readonly schedules: WikiReviewScheduleStore,
    private readonly pages: WikiPageStore,
    private readonly sources: WikiSourcesService,
  ) {}

  async get(id: string, user: AuthUser): Promise<WikiReviewScheduleContext> {
    const page = await this.editablePublication(id, user);
    return {
      ...(await this.schedules.find(id)),
      stateVersion: page.stateVersion,
      revision: page.revision,
      today: wikiReviewDay(),
    };
  }

  async save(
    id: string,
    input: SaveWikiReviewScheduleDto,
    user: AuthUser,
  ): Promise<WikiReviewSchedule> {
    if (input.dueOn !== null && input.dueOn < wikiReviewDay())
      throw new BadRequestException('Wiki review date must be today or later');
    await this.editablePublication(id, user);
    const result = await this.schedules.change(
      id,
      input.stateVersion,
      input.scheduleVersion,
      { dueOn: input.dueOn },
    );
    if (!result)
      throw new ConflictException('Wiki changed; reload before continuing');
    return result;
  }

  async complete(
    id: string,
    input: WikiReviewScheduleVersionDto,
    user: AuthUser,
  ): Promise<WikiReviewSchedule> {
    await this.editablePublication(id, user);
    const result = await this.schedules.change(
      id,
      input.stateVersion,
      input.scheduleVersion,
      { reviewedBy: user.id },
    );
    if (!result)
      throw new ConflictException(
        'Wiki review is inactive or changed; reload before continuing',
      );
    return result;
  }

  async due(
    user: AuthUser,
    after?: WikiDueReviewCursor,
  ): Promise<WikiDueReviewPage> {
    const today = wikiReviewDay();
    const rows = await this.schedules.due(user, today, pageSize + 1, after);
    const candidates = rows.slice(0, pageSize);
    const items = [];
    for await (const item of this.visible(candidates, user)) items.push(item);
    const cursor = rows.length > pageSize ? candidates.at(-1) : undefined;
    return {
      items,
      next: cursor ? { pageId: cursor.pageId, dueOn: cursor.dueOn } : null,
      today,
    };
  }

  async reminder(user: AuthUser) {
    const candidates = await this.schedules.due(
      user,
      wikiReviewDay(),
      pageSize,
    );
    for await (const item of this.visible(candidates, user)) {
      if (item) return { due: true };
    }
    return { due: false };
  }

  private async editablePublication(id: string, user: AuthUser) {
    const page = await this.pages.find(id, 'published', workspaceId(user));
    if (!page || !canEditWiki(page, user)) throw new NotFoundException();
    await this.sources.assertCurrent(page, user, page.inputSources);
    return page;
  }

  private async *visible(candidates: WikiDueReviewCandidate[], user: AuthUser) {
    const latest = await this.pages.publications(
      candidates.map(({ pageId }) => pageId),
      workspaceId(user),
    );
    const byId = new Map(latest.map((page) => [page.id, page]));
    const verify = this.sources.visibilityCheck(user);
    for (const { pageId, dueOn, revision, stateVersion } of candidates) {
      const page = byId.get(pageId);
      if (
        page &&
        canEditWiki(page, user) &&
        page.revision === revision &&
        page.stateVersion === stateVersion &&
        (await verify(page, page.inputSources))
      )
        yield { pageId, dueOn, revision, title: page.title };
    }
  }
}
