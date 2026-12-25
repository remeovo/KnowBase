import {
  ForbiddenException,
  type INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { RolesGuard } from '../common/auth/roles.guard';
import type { AuthUser } from '../auth/auth.types';
import { SourceQueryService } from '../rag/source-query.service';
import { UserRole } from '../users/entities/user.entity';
import { WikiBookController } from './wiki-book.controller';
import { WikiBookSearch } from './wiki-book-search';
import {
  SaveWikiBookDto,
  UpdateWikiBookDto,
  WikiBookCursorDto,
  WikiBookSearchDto,
} from './wiki-book.dto';
import { WikiBookService } from './wiki-book.service';
import { WikiBookStore, type WikiBookOutline } from './wiki-book.store';
import { WikiPageStore, type WikiPage } from './wiki-page.store';
import { WikiSourcesService } from './wiki-sources.service';

vi.mock('../rag/source-query.service', () => ({
  SourceQueryService: class SourceQueryService {},
}));

const actor = (username: string, role: UserRole): AuthUser => ({
  id: randomUUID(),
  username,
  displayName: username,
  role,
  team: 'ops',
});
const admin = actor('admin', UserRole.ADMIN);
const reader = actor('reader', UserRole.MEMBER);
const restricted = actor('restricted', UserRole.MEMBER);
const bookId = randomUUID();
const travelApproval = randomUUID();
const reimbursement = randomUUID();
const correction = randomUUID();
const pageIds = [travelApproval, reimbursement, correction];
const metadata = {
  title: ' Travel handbook ',
  description: 'Steps for a work trip.',
  pageIds,
};
let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function fixture() {
  let book: WikiBookOutline | undefined;
  const reference = {
    contentId: randomUUID(),
    generation: randomUUID(),
    version: 1,
    chunkIndex: 0,
  };
  const titles = new Map(
    pageIds.map((id, index) => [
      id,
      ['Approval', 'Private reimbursement', 'Correction'][index],
    ]),
  );
  const unavailable = new Set<string>();
  const removedDuringRead = new Set<string>();
  const uncitedInput = randomUUID();
  const publications = vi.fn(async (ids: string[]) =>
    ids.flatMap((id) => {
      const title = titles.get(id);
      if (!title) return [];
      return [
        {
          id,
          revision: 1,
          title,
          inputSources:
            id === reimbursement
              ? [{ documentId: uncitedInput, reference }]
              : [],
          sections: [
            {
              ...(id === correction ? { sectionId: 2 } : {}),
              heading: id === correction ? '补件与退回' : 'Rule',
              text: id === travelApproval ? '付款凭证可补件。' : title,
              citations: [
                { documentId: id, reference },
                ...(id === correction
                  ? [{ documentId: travelApproval, reference }]
                  : []),
              ],
            },
            ...(id === correction
              ? [
                  {
                    sectionId: 1,
                    heading: '其他说明',
                    text: '另见原文。',
                    citations: [{ documentId: id, reference }],
                  },
                ]
              : []),
          ],
        },
      ] as WikiPage[];
    }),
  );
  const books = {
    list: async () => ({ rows: book ? [book] : [], next: null }),
    find: async (id: string) => (book?.id === id ? book : undefined),
    containing: async (id: string) =>
      book?.pageIds.includes(id) ? book : undefined,
    currentPublications: async (_id: string, expected: WikiPage[]) =>
      new Set(
        expected
          .filter((entry) => !removedDuringRead.has(entry.id))
          .map((entry) => entry.id),
      ),
    create: vi.fn(async (input: SaveWikiBookDto) => {
      book = { ...input, id: bookId, structureVersion: 1 };
      return { id: bookId, structureVersion: 1 };
    }),
    update: vi.fn(async (id: string, input: UpdateWikiBookDto) => {
      if (!book || book.structureVersion !== input.structureVersion) return;
      book = { ...input, id, structureVersion: input.structureVersion + 1 };
      return { id, structureVersion: book.structureVersion };
    }),
  };
  const resolve = vi.fn(
    async (id: string, _reference: unknown, user: AuthUser) => {
      if (unavailable.has(id) || (id === uncitedInput && user === restricted))
        throw new ForbiddenException();
    },
  );
  const source = new WikiSourcesService({
    resolve,
  } as unknown as SourceQueryService);
  const service = new WikiBookService(
    books as unknown as WikiBookStore,
    { publications } as unknown as WikiPageStore,
    source,
  );
  const search = new WikiBookSearch(
    books as unknown as WikiBookStore,
    { publications } as unknown as WikiPageStore,
    source,
  );
  Reflect.defineMetadata(
    'design:paramtypes',
    [WikiBookService, WikiBookSearch],
    WikiBookController,
  );
  for (const [method, types] of [
    ['list', [WikiBookCursorDto, Object]],
    ['listManaged', [WikiBookCursorDto, Object]],
    ['create', [SaveWikiBookDto, Object]],
    ['update', [String, UpdateWikiBookDto, Object]],
    ['search', [String, WikiBookSearchDto, Object]],
  ] as const)
    Reflect.defineMetadata(
      'design:paramtypes',
      types,
      WikiBookController.prototype,
      method,
    );
  const module = await Test.createTestingModule({
    controllers: [WikiBookController],
    providers: [
      { provide: WikiBookService, useValue: service },
      { provide: WikiBookSearch, useValue: search },
    ],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.useGlobalGuards(
    {
      canActivate(context) {
        const request = context.switchToHttp().getRequest();
        request.user = [admin, reader, restricted].find(
          ({ id }) => id === request.headers['x-user'],
        );
        return Boolean(request.user);
      },
    },
    new RolesGuard(module.get(Reflector)),
  );
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/wiki/books`;
  const request = (user: AuthUser, path = '', method = 'GET', body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-user': user.id },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    request,
    books,
    titles,
    unavailable,
    uncitedInput,
    removedDuringRead,
    resolve,
  };
}

it('returns only authorized publications and builds neighbors from the filtered order', async () => {
  const { request, unavailable, titles } = await fixture();
  expect((await request(admin, '', 'POST', metadata)).status).toBe(201);
  const regular = await request(reader, `/${bookId}`);
  expect(regular.headers.get('cache-control')).toBe('private, no-store');
  expect(await regular.json()).toEqual({
    id: bookId,
    title: metadata.title.trim(),
    description: metadata.description,
    pages: pageIds.map((id) => ({ id, title: titles.get(id) })),
  });
  const context = await (
    await request(restricted, `/containing/${travelApproval}`)
  ).json();
  expect(context).toEqual({
    book: {
      id: bookId,
      title: metadata.title.trim(),
      pages: [travelApproval, correction].map((id) => ({
        id,
        title: titles.get(id),
      })),
    },
    previous: null,
    next: { id: correction, title: 'Correction' },
  });
  expect(
    await (await request(restricted, `/containing/${reimbursement}`)).json(),
  ).toEqual({ book: null });
  titles.set(travelApproval, 'Updated approval');
  expect((await (await request(reader, `/${bookId}`)).json()).pages[0]).toEqual(
    { id: travelApproval, title: 'Updated approval' },
  );
  unavailable.add(travelApproval);
  unavailable.add(correction);
  expect((await request(restricted, `/${bookId}`)).status).toBe(404);
  expect(await (await request(restricted)).json()).toEqual({
    items: [],
    next: null,
  });
});

it('ranks Chinese heading matches, deduplicates checks, and returns only still visible hits', async () => {
  const { request, titles, removedDuringRead, resolve } = await fixture();
  titles.set(reimbursement, '补件内部流程');
  expect((await request(admin, '', 'POST', metadata)).status).toBe(201);
  const search = (user: AuthUser, query: string) =>
    request(user, `/${bookId}/search?${new URLSearchParams({ q: query })}`);
  const full = await search(reader, '补件');
  expect(full.headers.get('cache-control')).toBe('private, no-store');
  expect(
    (await full.json()).items.map((item: { pageId: string }) => item.pageId),
  ).toEqual([reimbursement, correction, travelApproval]);
  resolve.mockClear();
  const limited = await (await search(restricted, '补件')).json();
  expect(limited).toEqual({
    items: [
      {
        pageId: correction,
        title: 'Correction',
        section: { position: 1, sectionId: 2, heading: '补件与退回' },
        excerpt: 'Correction',
      },
      {
        pageId: travelApproval,
        title: 'Approval',
        section: { position: 1, sectionId: 1, heading: 'Rule' },
        excerpt: '付款凭证可补件。',
      },
    ],
  });
  expect(
    resolve.mock.calls.filter(([id]) => id === travelApproval),
  ).toHaveLength(1);
  removedDuringRead.add(correction);
  expect((await (await search(restricted, '补件')).json()).items).toHaveLength(
    1,
  );
  expect(await (await search(restricted, '内部')).json()).toEqual({
    items: [],
  });
  expect(await (await search(reader, '无此结果')).json()).toEqual({
    items: [],
  });
  expect((await search(reader, ' '.repeat(2))).status).toBe(400);
  expect((await search(reader, '补'.repeat(81))).status).toBe(400);
});

it('restricts editing, validates membership, and rejects stale updates', async () => {
  const { request, books, unavailable, uncitedInput } = await fixture();
  expect((await request(reader, '', 'POST', metadata)).status).toBe(403);
  expect((await request(reader, '/manage')).status).toBe(403);
  expect(
    (
      await request(admin, '', 'POST', {
        ...metadata,
        pageIds: [travelApproval, travelApproval.toUpperCase()],
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(admin, '', 'POST', {
        ...metadata,
        pageIds: Array.from({ length: 17 }, () => randomUUID()),
      })
    ).status,
  ).toBe(400);
  expect(
    (await request(admin, '', 'POST', { ...metadata, pageIds: [randomUUID()] }))
      .status,
  ).toBe(404);
  expect(books.create).not.toHaveBeenCalled();
  await request(admin, '', 'POST', metadata);
  unavailable.add(uncitedInput);
  const manage = await request(admin, `/${bookId}/manage`);
  expect(await manage.json()).toMatchObject({
    entries: [
      { id: travelApproval, title: 'Approval' },
      { id: reimbursement, title: null },
      { id: correction, title: 'Correction' },
    ],
  });
  const edit = {
    ...metadata,
    structureVersion: 1,
    pageIds: [correction, travelApproval],
  };
  expect((await request(reader, `/${bookId}`, 'PUT', edit)).status).toBe(403);
  expect((await request(admin, `/${bookId}`, 'PUT', edit)).status).toBe(200);
  expect((await request(admin, `/${bookId}`, 'PUT', edit)).status).toBe(409);
  expect(books.update).toHaveBeenCalledOnce();
  expect(
    (await (await request(reader, `/${bookId}`)).json()).pages.map(
      (page: { id: string }) => page.id,
    ),
  ).toEqual(edit.pageIds);
});
