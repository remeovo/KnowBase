import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { observeAsyncStage } from '../observability/answer-telemetry';
import { workspaceId } from '../workspaces/workspace-context';
import { UserRole } from '../users/entities/user.entity';
import type {
  ListWikiPagesDto,
  WikiCitationDto,
  WikiDraftDto,
} from './wiki-draft.dto';
import {
  WikiPageStore,
  type WikiHead,
  type WikiRevision,
  type WikiView,
} from './wiki-page.store';
import { WikiSourcesService } from './wiki-sources.service';
import { visibleWikiLinks } from './wiki-related-pages';

export function canEditWiki(head: WikiHead, user: AuthUser) {
  return head.authorId === user.id || user.role === UserRole.ADMIN;
}

function revisionContent({
  revision,
  title,
  sections,
  inputSources,
  publishedAt,
  restoredFrom,
}: WikiRevision) {
  return { revision, title, sections, inputSources, publishedAt, restoredFrom };
}

@Injectable()
export class WikiPageService {
  constructor(
    private readonly pages: WikiPageStore,
    private readonly sources: WikiSourcesService,
  ) {}

  async create(
    draft: WikiDraftDto,
    user: AuthUser,
    inputSources: readonly WikiCitationDto[] = [],
    signal?: AbortSignal,
  ) {
    await observeAsyncStage('wiki.recheck_sources', () =>
      this.sources.assertCurrent(draft, user, inputSources),
    );
    signal?.throwIfAborted();
    const { id } = await observeAsyncStage('wiki.save_draft', () =>
      this.pages.insert(user.id, draft, inputSources, workspaceId(user)),
    );
    return { id, status: 'draft' as const };
  }

  async list(query: ListWikiPagesDto, user: AuthUser) {
    const published = query.status === 'published';
    const { rows, next } = await this.pages.list(
      published,
      published || user.role === UserRole.ADMIN ? null : user.id,
      query.before,
      query.scope === 'unfiled',
      workspaceId(user),
    );
    const items = [];
    for (const page of rows) {
      if (!(await this.sources.visible(page, user, page.inputSources)))
        continue;
      items.push({
        id: page.id,
        revision: page.revision,
        title: page.title,
        publishedAt: page.publishedAt,
      });
    }
    return { items, next };
  }

  async get(id: string, user: AuthUser, view?: Exclude<WikiView, 'editable'>) {
    const page = await this.pages.find(id, view, workspaceId(user));
    if (!page) throw new NotFoundException();
    const canEdit = canEditWiki(page, user);
    const isPublished = page.revision === page.publishedRevision;
    if (!isPublished && !canEdit) throw new NotFoundException();
    await this.sources.assertCurrent(page, user, page.inputSources);
    const relatedPages = await visibleWikiLinks(
      page.relatedPageIds ?? [],
      user,
      this.pages,
      this.sources,
    );
    const { restoredFrom, ...content } = revisionContent(page);
    return {
      id: page.id,
      ...content,
      ...(relatedPages.length ? { relatedPages } : {}),
      status: isPublished ? ('published' as const) : ('draft' as const),
      ...(canEdit
        ? {
            stateVersion: page.stateVersion,
            hasDraft: page.draftRevision !== null,
            restoredFrom,
          }
        : {}),
    };
  }

  async history(id: string, user: AuthUser, before?: number) {
    const head = await this.editorHead(id, user);
    const { rows, next } = await this.pages.listRevisions(head, before);
    const items = [];
    for (const snapshot of rows) {
      if (!(await this.sources.visible(snapshot, user, snapshot.inputSources)))
        continue;
      const { revision, title, publishedAt, restoredFrom } = snapshot;
      const status =
        revision === head.draftRevision
          ? 'draft'
          : revision === head.publishedRevision
            ? 'published'
            : 'archived';
      items.push({ revision, title, publishedAt, restoredFrom, status });
    }
    return {
      items,
      next,
      stateVersion: head.stateVersion,
      hasPublication: head.publishedRevision !== null,
      hasDraft: head.draftRevision !== null,
    };
  }

  async revision(id: string, revision: number, user: AuthUser) {
    if (revision < 1 || revision > 2147483647)
      throw new BadRequestException('Invalid Wiki revision');
    await this.editorHead(id, user);
    const snapshot = await this.pages.findRevision(
      id,
      revision,
      workspaceId(user),
    );
    if (!snapshot) throw new NotFoundException();
    await this.sources.assertCurrent(snapshot, user, snapshot.inputSources);
    return revisionContent(snapshot);
  }

  private async editorHead(id: string, user: AuthUser) {
    const head = await this.pages.findHead(id, workspaceId(user));
    if (!head || !canEditWiki(head, user)) throw new NotFoundException();
    return head;
  }
}
