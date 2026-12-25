import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import { UserRole } from '../users/entities/user.entity';
import type { SaveWikiBookDto, UpdateWikiBookDto } from './wiki-book.dto';
import {
  WikiBookMembershipConflict,
  WikiBookStore,
  type WikiBookOutline,
} from './wiki-book.store';
import { WikiPageStore, type WikiPage } from './wiki-page.store';
import { WikiSourcesService } from './wiki-sources.service';

function summary({ id, title }: WikiBookOutline) {
  return { id, title };
}

function assertAdmin(user: AuthUser) {
  if (user.role !== UserRole.ADMIN) throw new ForbiddenException();
}

function structureConflict() {
  return new ConflictException(
    'Wiki book changed or a page is already assigned',
  );
}

@Injectable()
export class WikiBookService {
  constructor(
    private readonly books: WikiBookStore,
    private readonly pages: WikiPageStore,
    private readonly sources: WikiSourcesService,
  ) {}

  async list(user: AuthUser, before?: string, manage = false) {
    if (manage) assertAdmin(user);
    const { rows, next } = await this.books.list(before, workspaceId(user));
    const items = [];
    for (const book of rows) {
      if (manage || (await this.visiblePages(book, user, true)).length)
        items.push(summary(book));
    }
    return { items, next };
  }

  async get(id: string, user: AuthUser) {
    const book = await this.requireBook(id, user);
    const pages = await this.visiblePages(book, user);
    if (!pages.length) throw new NotFoundException();
    return { ...summary(book), description: book.description, pages };
  }

  async containing(pageId: string, user: AuthUser) {
    const book = await this.books.containing(pageId, workspaceId(user));
    if (!book) return { book: null };
    const pages = await this.visiblePages(book, user);
    const index = pages.findIndex((page) => page.id === pageId);
    if (index < 0) return { book: null };
    return {
      book: { ...summary(book), pages },
      previous: pages[index - 1] ?? null,
      next: pages[index + 1] ?? null,
    };
  }

  async manage(id: string, user: AuthUser) {
    assertAdmin(user);
    const book = await this.requireBook(id, user);
    const titles = new Map(
      (await this.visiblePages(book, user)).map((page) => [
        page.id,
        page.title,
      ]),
    );
    const { pageIds, ...details } = book;
    return {
      ...details,
      entries: pageIds.map((id) => ({ id, title: titles.get(id) ?? null })),
    };
  }

  async create(input: SaveWikiBookDto, user: AuthUser) {
    assertAdmin(user);
    await this.assertAddable(input.pageIds, user);
    return this.save(() => this.books.create(input, workspaceId(user)));
  }

  async update(id: string, input: UpdateWikiBookDto, user: AuthUser) {
    assertAdmin(user);
    const book = await this.requireBook(id, user);
    if (book.structureVersion !== input.structureVersion)
      throw structureConflict();
    const existing = new Set(book.pageIds);
    await this.assertAddable(
      input.pageIds.filter((pageId) => !existing.has(pageId)),
      user,
    );
    return this.save(() => this.books.update(id, input, workspaceId(user)));
  }

  private async requireBook(id: string, user: AuthUser) {
    const book = await this.books.find(id, workspaceId(user));
    if (!book) throw new NotFoundException();
    return book;
  }

  private async visiblePages(
    book: WikiBookOutline,
    user: AuthUser,
    firstOnly = false,
  ) {
    const visible = [];
    for (const page of await this.pages.publications(
      book.pageIds,
      workspaceId(user),
    )) {
      if (!(await this.canRead(page, user))) continue;
      visible.push({ id: page.id, title: page.title });
      if (firstOnly) break;
    }
    return visible;
  }

  private canRead(page: WikiPage, user: AuthUser) {
    return this.sources.visible(page, user, page.inputSources);
  }

  private async assertAddable(ids: string[], user: AuthUser) {
    const pages = await this.pages.publications(ids, workspaceId(user));
    if (pages.length !== ids.length)
      throw new NotFoundException('Wiki page is not available');
    for (const page of pages) {
      if (!(await this.canRead(page, user)))
        throw new NotFoundException('Wiki page is not available');
    }
  }

  private async save(
    write: () => Promise<{ id: string; structureVersion: number } | undefined>,
  ) {
    try {
      const result = await write();
      if (!result) throw structureConflict();
      return result;
    } catch (error) {
      if (error instanceof WikiBookMembershipConflict)
        throw structureConflict();
      throw error;
    }
  }
}
