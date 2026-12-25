import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import { UserRole } from '../users/entities/user.entity';
import type {
  EditWikiDraftDto,
  RestoreWikiRevisionDto,
} from './wiki-draft.dto';
import { canEditWiki } from './wiki-page.service';
import { WikiPageStore, type WikiHead } from './wiki-page.store';
import { WikiSourcesService } from './wiki-sources.service';
import { editWikiLinks } from './wiki-related-pages';
import { editWikiSections } from './wiki-section-order';
import { retainWikiEditSources } from './wiki-edit-provenance';

function assertAdmin(user: AuthUser) {
  if (user.role !== UserRole.ADMIN) throw new ForbiddenException();
}

function assertUnchanged(head: WikiHead, expected: number) {
  if (head.stateVersion !== expected) throw changed();
}

function changed() {
  return new ConflictException('Wiki changed; reload before continuing');
}

@Injectable()
export class WikiVersionService {
  constructor(
    private readonly pages: WikiPageStore,
    private readonly sources: WikiSourcesService,
  ) {}

  async edit(id: string, input: EditWikiDraftDto, user: AuthUser) {
    const page = await this.pages.find(id, 'editable', workspaceId(user));
    if (!page || !canEditWiki(page, user)) throw new NotFoundException();
    assertUnchanged(page, input.stateVersion);
    const sections = editWikiSections(
      page.sections,
      input.sections,
      page.latestRevision,
    );
    const sources = retainWikiEditSources(
      page.inputSources,
      page.sections,
      sections,
    );
    await this.sources.assertCurrent(
      { title: input.title, sections },
      user,
      sources,
    );
    const relatedPageIds = await editWikiLinks(
      page,
      input,
      user,
      this.pages,
      this.sources,
    );
    const draft = {
      title: input.title,
      ...(relatedPageIds ? { relatedPageIds } : {}),
      sections,
    };
    if (!(await this.pages.append(page, user.id, draft, sources)))
      throw changed();
    return { id, status: 'draft' as const };
  }

  async publish(id: string, stateVersion: number, user: AuthUser) {
    assertAdmin(user);
    const page = await this.pages.find(id, 'draft', workspaceId(user));
    if (!page) {
      if (!(await this.pages.findHead(id, workspaceId(user))))
        throw new NotFoundException();
      throw new ConflictException('Wiki has no draft to publish');
    }
    assertUnchanged(page, stateVersion);
    await this.sources.assertCurrent(page, user, page.inputSources);
    if (!(await this.pages.publish(page, user.id))) throw changed();
    return { id, status: 'published' as const };
  }

  async withdraw(id: string, stateVersion: number, user: AuthUser) {
    assertAdmin(user);
    const head = await this.requireHead(id, user);
    assertUnchanged(head, stateVersion);
    if (!head.publishedRevision)
      throw new ConflictException('Wiki has no publication to withdraw');
    if (!(await this.pages.withdraw(head))) throw changed();
    return { id, status: 'withdrawn' as const };
  }

  async restore(id: string, input: RestoreWikiRevisionDto, user: AuthUser) {
    assertAdmin(user);
    const head = await this.requireHead(id, user);
    assertUnchanged(head, input.stateVersion);
    if (head.draftRevision === input.revision)
      throw new ConflictException('Wiki revision is already the current draft');
    const snapshot = await this.pages.findRevision(
      id,
      input.revision,
      workspaceId(user),
    );
    if (!snapshot) throw new NotFoundException();
    await this.sources.assertCurrent(snapshot, user, snapshot.inputSources);
    if (
      !(await this.pages.append(
        head,
        user.id,
        snapshot,
        snapshot.inputSources,
        snapshot.revision,
      ))
    )
      throw changed();
    return { id, status: 'draft' as const };
  }

  private async requireHead(id: string, user: AuthUser) {
    const head = await this.pages.findHead(id, workspaceId(user));
    if (!head) throw new NotFoundException();
    return head;
  }
}
