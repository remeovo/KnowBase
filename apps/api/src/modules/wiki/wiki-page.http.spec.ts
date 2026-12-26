import {
  ConflictException,
  ForbiddenException,
  type INestApplication,
  Logger,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { currentAnswerExecution } from '../answer/answer-execution';
import {
  captureModelResponse,
  observeModelCall,
} from '../observability/model-call-telemetry';
import { afterEach, expect, it, vi } from 'vitest';
import type { AuthUser } from '../auth/auth.types';
import { RolesGuard } from '../common/auth/roles.guard';
import { SourceQueryService } from '../rag/source-query.service';
import { UserRole } from '../users/entities/user.entity';
import { LEGACY_WORKSPACE_ID } from '../workspaces/workspace-context';
import {
  EditWikiDraftDto,
  GenerateWikiDraftDto,
  ListWikiPagesDto,
  ListWikiRevisionsDto,
  ReadWikiPageDto,
  RebuildWikiDraftDto,
  RestoreWikiRevisionDto,
  WikiCitationDto,
  WikiDraftDto,
  WikiStateDto,
} from './wiki-draft.dto';
import { WikiDraftComposer } from './wiki-draft-composer';
import { WikiGenerationService } from './wiki-generation.service';
import { WikiOwnershipController } from './wiki-ownership.controller';
import { TransferWikiOwnershipDto } from './wiki-ownership.dto';
import { WikiOwnershipService } from './wiki-ownership.service';
import type { WikiOwnershipStore } from './wiki-ownership.store';
import { WikiPageController } from './wiki-page.controller';
import { WikiPageService } from './wiki-page.service';
import {
  WikiPageStore,
  type WikiHead,
  type WikiRevision,
  type WikiView,
} from './wiki-page.store';
import { WikiRebuildService } from './wiki-rebuild.service';
import { WikiTelemetryService } from './wiki-telemetry.service';
import { WikiSourcesService } from './wiki-sources.service';
import { WikiVersionService } from './wiki-version.service';

vi.mock('../rag/source-query.service', () => ({
  SourceQueryService: class SourceQueryService {},
}));
vi.mock('../answer/chat-model.service', () => ({
  ChatModelService: class ChatModelService {},
}));

const pageId = randomUUID();
const linkedPageId = randomUUID();
const linkedDocumentId = randomUUID();
const documentId = randomUUID();
const reference = {
  contentId: randomUUID(),
  generation: randomUUID(),
  version: 2,
  chunkIndex: 0,
};
const draft = {
  title: '  Refund workflow  ',
  sections: [
    {
      heading: 'Approval',
      text: 'A reviewer approves the claim.',
      citations: [{ documentId, reference }],
    },
  ],
};
const user = (username: string, role: UserRole): AuthUser => ({
  id: randomUUID(),
  username,
  displayName: username,
  role,
  team: 'ops',
});
const author = user('author', UserRole.MEMBER);
const reader = user('reader', UserRole.MEMBER);
const admin = user('admin', UserRole.ADMIN);
let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
});

async function fixture() {
  let head: WikiHead | undefined;
  const snapshots = new Map<number, WikiRevision>();
  const insert = vi.fn(
    async (
      authorId: string,
      input: WikiDraftDto,
      inputSources: WikiCitationDto[],
    ) => {
      head = {
        id: pageId,
        authorId,
        draftRevision: 1,
        publishedRevision: null,
        latestRevision: 1,
        stateVersion: 1,
      };
      snapshots.set(1, {
        ...input,
        inputSources,
        revision: 1,
        publishedAt: null,
        restoredFrom: null,
      });
      return { id: pageId };
    },
  );
  const find = async (id: string, view: WikiView = 'default') => {
    if (!head || id !== head.id) return;
    const { draftRevision, publishedRevision } = head;
    const revision = {
      draft: draftRevision,
      published: publishedRevision,
      default: publishedRevision ?? draftRevision,
      editable: draftRevision ?? publishedRevision,
    }[view];
    const snapshot = revision && snapshots.get(revision);
    if (snapshot) return { ...head, ...snapshot };
  };
  const publish = vi.fn(async (expected: WikiHead) => {
    if (!head?.draftRevision || expected.stateVersion !== head.stateVersion)
      return false;
    const draft = snapshots.get(head.draftRevision)!;
    snapshots.set(draft.revision, {
      ...draft,
      publishedAt: new Date('2026-01-01'),
    });
    head = {
      ...head,
      publishedRevision: draft.revision,
      draftRevision: null,
      stateVersion: head.stateVersion + 1,
    };
    return true;
  });
  const append = vi.fn(
    async (
      expected: WikiHead,
      _editorId: string,
      wiki: WikiDraftDto & { relatedPageIds?: string[] },
      inputSources: WikiCitationDto[],
      restoredFrom?: number,
    ) => {
      if (!head || expected.stateVersion !== head.stateVersion) return false;
      const revision = head.latestRevision + 1;
      snapshots.set(revision, {
        title: wiki.title,
        sections: wiki.sections,
        relatedPageIds: wiki.relatedPageIds,
        inputSources,
        revision,
        restoredFrom: restoredFrom ?? null,
        publishedAt: null,
      });
      head = {
        ...head,
        latestRevision: revision,
        draftRevision: revision,
        stateVersion: head.stateVersion + 1,
      };
      return true;
    },
  );
  const withdraw = vi.fn(async (expected: WikiHead) => {
    if (!head?.publishedRevision || expected.stateVersion !== head.stateVersion)
      return false;
    head = {
      ...head,
      publishedRevision: null,
      stateVersion: head.stateVersion + 1,
    };
    return true;
  });
  const resolve = vi.fn().mockResolvedValue({ excerpt: 'source' });
  const ownership = {
    find: vi.fn(async (id: string) => {
      if (!head || head.id !== id) return;
      const owner = head.authorId === author.id ? author : reader;
      return {
        stateVersion: head.stateVersion,
        username: owner.username,
        displayName: owner.displayName,
        active: true,
      };
    }),
    transfer: vi.fn(
      async (id: string, stateVersion: number, username: string) => {
        if (!head || head.id !== id) return { status: 'missing' };
        if (head.stateVersion !== stateVersion) return { status: 'stale' };
        const recipient = [author, reader].find(
          (user) => user.username === username,
        );
        if (!recipient) return { status: 'ineligible' };
        if (recipient.id === head.authorId) return { status: 'unchanged' };
        head = {
          ...head,
          authorId: recipient.id,
          stateVersion: stateVersion + 1,
        };
        return { status: 'transferred', stateVersion: head.stateVersion };
      },
    ),
  };
  const list = vi.fn(async (published: boolean, owner: string | null) => {
    const page = await find(pageId, published ? 'published' : 'draft');
    return {
      rows: page && (!owner || page.authorId === owner) ? [page] : [],
      next: null,
    };
  });
  const pages = {
    insert,
    find,
    list,
    publish,
    append,
    withdraw,
    publications: async (ids: string[]) =>
      ids.includes(linkedPageId)
        ? [
            {
              ...draft,
              id: linkedPageId,
              title: 'Linked policy',
              inputSources: [{ documentId: linkedDocumentId, reference }],
            },
          ]
        : [],
    findHead: async (id: string) => (head?.id === id ? head : undefined),
    findRevision: async (id: string, revision: number) =>
      head?.id === id ? snapshots.get(revision) : undefined,
    listRevisions: async (_head: WikiHead, before?: number) => ({
      rows: [...snapshots.values()]
        .reverse()
        .filter((row) => !before || row.revision < before),
      next: null,
    }),
  } as unknown as WikiPageStore;
  const sources = new WikiSourcesService({
    resolve,
  } as unknown as SourceQueryService);
  Reflect.defineMetadata(
    'design:paramtypes',
    [
      WikiPageService,
      WikiGenerationService,
      WikiVersionService,
      WikiRebuildService,
      WikiTelemetryService,
    ],
    WikiPageController,
  );
  Reflect.defineMetadata(
    'design:paramtypes',
    [WikiOwnershipService],
    WikiOwnershipController,
  );
  Reflect.defineMetadata(
    'design:paramtypes',
    [String, TransferWikiOwnershipDto, Object],
    WikiOwnershipController.prototype,
    'transfer',
  );
  for (const [method, params] of [
    ['generate', [GenerateWikiDraftDto, Object, Object]],
    ['rebuild', [String, RebuildWikiDraftDto, Object, Object]],
    ['list', [ListWikiPagesDto, Object]],
    ['get', [String, ReadWikiPageDto, Object]],
    ['history', [String, ListWikiRevisionsDto, Object]],
    ['edit', [String, EditWikiDraftDto, Object]],
    ['publish', [String, WikiStateDto, Object]],
    ['withdraw', [String, WikiStateDto, Object]],
    ['restore', [String, RestoreWikiRevisionDto, Object]],
  ] as const) {
    Reflect.defineMetadata(
      'design:paramtypes',
      params,
      WikiPageController.prototype,
      method,
    );
  }
  const service = new WikiPageService(pages, sources);
  const reserve = vi.fn().mockResolvedValue(undefined);
  const generate = vi.fn(async (_prompt: string) =>
    observeModelCall('fixture-model', async () => {
      expect(currentAnswerExecution()?.modelCallLimit).toBe(1);
      expect(currentAnswerExecution()?.transportRetryUsed).toBe(true);
      captureModelResponse({
        usage_metadata: { input_tokens: 37, output_tokens: 12 },
      });
      return JSON.stringify([
        { heading: 'Approval', text: 'Check the claim.', citations: [1] },
      ]);
    }),
  );
  const composer = new WikiDraftComposer(
    sources,
    { reserve } as never,
    { generate } as never,
  );
  Reflect.defineMetadata(
    'design:paramtypes',
    [WikiDraftDto, Object],
    WikiPageController.prototype,
    'create',
  );
  const module = await Test.createTestingModule({
    controllers: [WikiPageController, WikiOwnershipController],
    providers: [
      {
        provide: WikiVersionService,
        useValue: new WikiVersionService(pages, sources),
      },
      {
        provide: WikiPageService,
        useValue: service,
      },
      {
        provide: WikiOwnershipService,
        useValue: new WikiOwnershipService(
          ownership as unknown as WikiOwnershipStore,
        ),
      },
      {
        provide: WikiGenerationService,
        useValue: new WikiGenerationService(composer, service),
      },
      {
        provide: WikiRebuildService,
        useValue: new WikiRebuildService(pages, composer, sources),
      },
      { provide: WikiTelemetryService, useValue: new WikiTelemetryService() },
    ],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.useGlobalGuards(
    {
      canActivate(context) {
        const request = context.switchToHttp().getRequest();
        request.user = [author, reader, admin].find(
          ({ id }) => id === request.headers['x-fixture-user'],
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
  const base = await app.getUrl();
  const request = (actor: AuthUser, path = '', data?: unknown) =>
    fetch(`${base}/wiki/pages${path}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fixture-user': actor.id,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  return {
    request,
    insert,
    append,
    publish,
    withdraw,
    resolve,
    generate,
    reserve,
    ownership,
  };
}

it('hands off a page without bypassing source checks or allowing stale edits', async () => {
  const { request, ownership, resolve } = await fixture();
  const page = `/${pageId}`;
  const path = `${page}/ownership`;
  expect((await request(author, '', draft)).status).toBe(201);
  expect((await request(author, path)).status).toBe(403);
  expect(
    (
      await request(author, path, {
        stateVersion: 1,
        username: reader.username,
      })
    ).status,
  ).toBe(403);
  expect(ownership.find).not.toHaveBeenCalled();
  expect(ownership.transfer).not.toHaveBeenCalled();
  expect((await request(admin, '/invalid/ownership')).status).toBe(400);
  expect((await request(admin, `/${randomUUID()}/ownership`)).status).toBe(404);
  const before = await request(admin, path);
  expect(before.headers.get('cache-control')).toBe('private, no-store');
  expect(await before.json()).toEqual({
    stateVersion: 1,
    username: author.username,
    displayName: author.displayName,
    active: true,
  });
  expect(
    (await request(admin, path, { stateVersion: 1, username: '   ' })).status,
  ).toBe(400);
  expect(ownership.transfer).not.toHaveBeenCalled();
  for (const username of [author.username, 'not-an-active-user']) {
    expect(
      (await request(admin, path, { stateVersion: 1, username })).status,
    ).toBe(400);
  }

  resolve.mockRejectedValue(new ForbiddenException());
  expect((await request(admin, page)).status).toBe(404);
  const transferred = await request(admin, path, {
    stateVersion: 1,
    username: ` ${reader.username} `,
  });
  expect(transferred.status).toBe(201);
  expect(await transferred.json()).toEqual({
    status: 'transferred',
    stateVersion: 2,
  });
  expect(ownership.transfer).toHaveBeenLastCalledWith(
    pageId,
    1,
    reader.username,
    admin.id,
    LEGACY_WORKSPACE_ID,
  );
  expect(
    (await request(admin, path, { stateVersion: 1, username: author.username }))
      .status,
  ).toBe(409);
  expect((await request(reader, page)).status).toBe(404);

  resolve.mockResolvedValue({ excerpt: 'source' });
  expect((await request(author, page)).status).toBe(404);
  expect((await request(reader, `${page}/edit`, revisionInput(1))).status).toBe(
    409,
  );
  const next = await request(reader, page);
  expect(await next.json()).toMatchObject({
    stateVersion: 2,
    revision: 1,
    status: 'draft',
    sections: draft.sections,
  });
  expect((await request(reader, `${page}/edit`, revisionInput(2))).status).toBe(
    201,
  );
});

it('rebuilds an unreadable page only from new evidence without changing the publication or old revisions', async () => {
  const { request, append, insert, reserve, resolve, generate } =
    await fixture();
  const path = `/${pageId}`;
  const endpoint = `${path}/rebuild`;
  const fresh = {
    documentId,
    reference: { ...reference, version: 3, generation: randomUUID() },
  };
  const unused = { documentId: randomUUID(), reference: fresh.reference };
  expect((await request(author, '', draft)).status).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);
  expect((await request(author, `${path}/edit`, revisionInput(2))).status).toBe(
    201,
  );
  const oldPublication = await (await request(reader, path)).json();
  const priorDraft = await (await request(author, `${path}?view=draft`)).json();
  resolve.mockImplementation(async (_id, sourceReference) => {
    if (sourceReference.version === reference.version)
      throw new ForbiddenException();
    return { excerpt: 'Allowed new excerpt' };
  });
  expect((await request(author, path)).status).toBe(404);
  expect((await request(reader, endpoint)).status).toBe(404);
  const context = await request(author, endpoint);
  expect(context.headers.get('cache-control')).toBe('private, no-store');
  expect(await context.json()).toEqual({ stateVersion: 3, hasDraft: true });
  const input = {
    stateVersion: 3,
    title: 'Rebuilt policy',
    sources: [fresh, unused],
  };
  expect(
    (await request(reader, endpoint, { ...input, replaceDraft: true })).status,
  ).toBe(404);
  expect((await request(author, endpoint, input)).status).toBe(409);
  expect(
    (
      await request(author, endpoint, {
        ...input,
        stateVersion: 2,
        replaceDraft: true,
      })
    ).status,
  ).toBe(409);
  expect(
    (await request(author, endpoint, { ...input, replaceDraft: 'true' }))
      .status,
  ).toBe(400);
  expect(reserve).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  expect(append).toHaveBeenCalledTimes(1);

  const rebuilt = await request(author, endpoint, {
    ...input,
    replaceDraft: true,
  });
  expect(rebuilt.status).toBe(201);
  expect(await rebuilt.json()).toEqual({ id: pageId, status: 'draft' });
  expect(insert).toHaveBeenCalledOnce();
  expect(reserve).toHaveBeenCalledOnce();
  expect(generate).toHaveBeenCalledOnce();
  expect(generate.mock.calls[0][0]).toContain('Allowed new excerpt');
  expect(generate.mock.calls[0][0]).not.toContain(draft.sections[0].text);
  expect(generate.mock.calls[0][0]).not.toContain(priorDraft.title);
  expect((await request(reader, path)).status).toBe(404);
  expect((await request(reader, `${path}?view=draft`)).status).toBe(404);
  expect(
    await (await request(author, `${path}?view=draft`)).json(),
  ).toMatchObject({
    revision: 3,
    title: input.title,
    inputSources: [fresh, unused],
    sections: [{ sectionId: 17, citations: [fresh] }],
  });
  resolve.mockResolvedValue({ excerpt: 'source' });
  expect(await (await request(reader, path)).json()).toEqual(oldPublication);
  expect(
    await (await request(author, `${path}/versions/2`)).json(),
  ).toMatchObject({
    title: priorDraft.title,
    sections: priorDraft.sections,
  });
  expect(
    (
      await request(author, `${path}/edit`, {
        title: input.title,
        stateVersion: 4,
        sections: [{ sectionId: 17, heading: 'Edited', text: 'Revised.' }],
      })
    ).status,
  ).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 5 })).status,
  ).toBe(201);
  expect(await (await request(reader, path)).json()).toMatchObject({
    id: pageId,
    revision: 4,
    inputSources: [fresh, unused],
    sections: [{ sectionId: 17, citations: [fresh] }],
  });
});

it('never writes a rebuilt snapshot when selected evidence fails or the page changes during the model call', async () => {
  const { request, append, reserve, resolve, generate } = await fixture();
  const path = `/${pageId}`;
  expect((await request(author, '', draft)).status).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);
  const input = {
    stateVersion: 2,
    title: 'Rebuilt policy',
    sources: [{ documentId, reference }],
  };
  resolve.mockRejectedValueOnce(new ForbiddenException());
  expect((await request(author, `${path}/rebuild`, input)).status).toBe(404);
  expect(reserve).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  resolve
    .mockResolvedValueOnce({ excerpt: 'Allowed' })
    .mockRejectedValueOnce(new ConflictException());
  expect((await request(author, `${path}/rebuild`, input)).status).toBe(404);
  expect(append).not.toHaveBeenCalled();
  generate.mockResolvedValueOnce('invalid model output');
  expect((await request(author, `${path}/rebuild`, input)).status).toBe(502);
  expect(append).not.toHaveBeenCalled();
  generate.mockImplementationOnce(async () => {
    expect(
      (await request(admin, `${path}/withdraw`, { stateVersion: 2 })).status,
    ).toBe(201);
    return JSON.stringify([
      { heading: 'Rule', text: 'New text', citations: [1] },
    ]);
  });
  expect((await request(author, `${path}/rebuild`, input)).status).toBe(409);
  expect((await request(author, `${path}?view=draft`)).status).toBe(404);
  expect((await request(author, `${path}/versions/2`)).status).toBe(404);
  expect(await (await request(author, `${path}/rebuild`)).json()).toEqual({
    stateVersion: 3,
    hasDraft: false,
  });
});

it('keeps drafts private, then returns an approved page with versioned citations', async () => {
  const { request, publish, resolve } = await fixture();
  const created = await request(author, '', draft);
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ id: pageId, status: 'draft' });
  const path = `/${pageId}`;
  expect((await request(author, path)).status).toBe(200);
  expect((await request(reader, path)).status).toBe(404);
  expect((await request(reader, `${path}/publish`, {})).status).toBe(403);
  expect(publish).not.toHaveBeenCalled();
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(409);
  const published = await request(reader, path);
  expect(published.headers.get('cache-control')).toBe('private, no-store');
  expect(await published.json()).toEqual({
    id: pageId,
    title: 'Refund workflow',
    revision: 1,
    sections: draft.sections,
    inputSources: [],
    status: 'published',
    publishedAt: '2026-01-01T00:00:00.000Z',
  });
  expect(resolve).toHaveBeenLastCalledWith(documentId, reference, reader);
});

it('persists every model input and hides the draft from the queue if an uncited input is revoked', async () => {
  const { request, insert, publish, generate, reserve, resolve } =
    await fixture();
  const first = { documentId, reference };
  const second = { documentId: randomUUID(), reference };
  const created = await request(author, '/generate', {
    title: 'Refund workflow',
    sources: [first, second],
  });
  expect(created.status).toBe(201);
  expect(reserve).toHaveBeenCalledOnce();
  expect(generate).toHaveBeenCalledOnce();
  expect(insert).toHaveBeenCalledWith(
    author.id,
    expect.objectContaining({
      sections: [expect.objectContaining({ citations: [first] })],
    }),
    [first, second],
    LEGACY_WORKSPACE_ID,
  );
  expect(publish).not.toHaveBeenCalled();
  expect(await (await request(reader, '?status=draft')).json()).toEqual({
    items: [],
    next: null,
  });
  expect(
    (await (await request(admin, '?status=draft')).json()).items,
  ).toHaveLength(1);
  resolve.mockImplementation(async (id) => {
    if (id === second.documentId) throw new ForbiddenException();
    return { excerpt: 'accessible' };
  });
  const queue = await request(admin, '?status=draft');
  expect(queue.headers.get('cache-control')).toBe('private, no-store');
  expect(await queue.json()).toEqual({ items: [], next: null });
  expect(
    (await request(admin, `/${pageId}/publish`, { stateVersion: 1 })).status,
  ).toBe(404);
});

it('does not charge quota for invalid selection or save an invented citation or changed source', async () => {
  const { request, insert, generate, resolve, reserve } = await fixture();
  const source = { documentId, reference };
  const input = { title: 'Refund workflow', sources: [source] };
  expect(
    (
      await request(author, '/generate', {
        ...input,
        sources: [source, source],
      })
    ).status,
  ).toBe(400);
  resolve.mockRejectedValueOnce(new ForbiddenException());
  expect((await request(author, '/generate', input)).status).toBe(404);
  expect(reserve).not.toHaveBeenCalled();
  generate.mockResolvedValueOnce(
    '[{"heading":"h","text":"t","citations":[2]}]',
  );
  expect((await request(author, '/generate', input)).status).toBe(502);
  resolve
    .mockResolvedValueOnce({ excerpt: 'source' })
    .mockRejectedValueOnce(new ConflictException());
  expect((await request(author, '/generate', input)).status).toBe(404);
  expect(insert).not.toHaveBeenCalled();
});

it('correlates draft requests with redacted usage and failure events, without changing responses', async () => {
  const { request, insert, generate, resolve } = await fixture();
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const title = 'Private subject must not appear in telemetry';
  const source = { documentId, reference };
  const input = { title, sources: [source] };
  const success = await request(author, '/generate', input);
  expect(success.status).toBe(201);
  const requestId = success.headers.get('x-request-id');
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/iu);
  const events = log.mock.calls.map(([message]) => JSON.parse(message));
  expect(
    events.every(
      (event) =>
        event.requestId === requestId && event.operation === 'generate',
    ),
  ).toBe(true);
  expect(
    events.filter(({ event }) => event === 'wiki.operation.completed'),
  ).toEqual([
    expect.objectContaining({
      modelCalls: 1,
      usage: {
        reportedInputTokens: 37,
        reportedOutputTokens: 12,
        reportedTotalTokens: 49,
        completeCalls: 1,
        unknownCalls: 0,
      },
    }),
  ]);
  expect(events).toContainEqual(
    expect.objectContaining({
      event: 'wiki.operation.model',
      outcome: 'completed',
      usage: { inputTokens: 37, outputTokens: 12, totalTokens: 49 },
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      event: 'wiki.operation.stage',
      stage: 'wiki.save_draft',
    }),
  );

  const failed = async (
    status: number,
    errorCode: string,
    stage: string,
    modelCalls: number,
  ) => {
    const response = await request(author, '/generate', input);
    expect(response.status).toBe(status);
    expect(JSON.parse(warn.mock.lastCall?.[0])).toMatchObject({
      event: 'wiki.operation.failed',
      requestId: response.headers.get('x-request-id'),
      errorCode,
      stage,
      modelCalls,
    });
  };
  resolve.mockRejectedValueOnce(
    new ForbiddenException('Private source error detail'),
  );
  await failed(404, 'NOT_AVAILABLE', 'wiki.read_sources', 0);
  generate.mockImplementationOnce(() =>
    observeModelCall(
      'fixture-model',
      async () =>
        '[{"heading":"private draft","text":"not logged","citations":[9]}]',
    ),
  );
  await failed(502, 'INVALID_DRAFT', 'wiki.validate_draft', 1);
  resolve
    .mockResolvedValueOnce({ excerpt: 'private excerpt' })
    .mockRejectedValueOnce(new NotFoundException());
  await failed(404, 'NOT_AVAILABLE', 'wiki.recheck_sources', 1);
  expect(insert).toHaveBeenCalledOnce();
  const text = [...log.mock.calls, ...warn.mock.calls].flat().join('\n');
  for (const secret of [
    title,
    documentId,
    author.id,
    'private draft',
    'private excerpt',
    'Private source error detail',
  ])
    expect(text).not.toContain(secret);
});

it('rejects missing and malformed citations before writing a draft', async () => {
  const { request, insert, resolve } = await fixture();
  const [section] = draft.sections;
  for (const citations of [
    [],
    [null],
    [{ documentId, reference: { version: 2 } }],
  ]) {
    const response = await request(author, '', {
      ...draft,
      sections: [{ ...section, citations }],
    });
    expect(response.status).toBe(400);
  }
  expect(insert).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
});

it('does not write on stale sources and hides all page content after revocation', async () => {
  const { request, insert, publish, resolve } = await fixture();
  const path = `/${pageId}`;
  resolve.mockRejectedValueOnce(new ForbiddenException());
  expect((await request(author, '', draft)).status).toBe(404);
  expect(insert).not.toHaveBeenCalled();
  expect((await request(author, '', draft)).status).toBe(201);
  resolve.mockRejectedValueOnce(new ConflictException());
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(404);
  expect(publish).not.toHaveBeenCalled();
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);
  for (const error of [
    new ForbiddenException(),
    new ConflictException(),
    new NotFoundException(),
  ]) {
    resolve.mockRejectedValueOnce(error);
    const blocked = await request(reader, path);
    expect(blocked.status).toBe(404);
    expect(await blocked.text()).not.toContain(draft.sections[0].text);
  }
});

const revisionInput = (stateVersion: number) => ({
  stateVersion,
  title: 'Revised refund workflow',
  sections: [{ heading: 'Review', text: 'Check and approve the claim.' }],
});

it('keeps section identities and citations across reordering, publication and restoring', async () => {
  const { request, append } = await fixture();
  const path = `/${pageId}`;
  const first = draft.sections[0];
  const second = {
    heading: 'Exceptions',
    text: 'Verify the exceptions.',
    citations: [
      { documentId: randomUUID(), reference: { ...reference, chunkIndex: 2 } },
    ],
  };
  const original = [first, second];
  expect(
    (await request(author, '', { ...draft, sections: original })).status,
  ).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);
  const moved = [
    { sectionId: 2, heading: 'Renamed exceptions', text: second.text },
    { sectionId: 1, heading: first.heading, text: first.text },
  ];
  const change = (sections: unknown[]) =>
    request(author, `${path}/edit`, {
      title: draft.title,
      stateVersion: 2,
      sections,
    });
  for (const invalid of [
    [moved[0], moved[0]],
    [moved[0], { ...moved[1], sectionId: undefined }],
    [moved[0], { ...moved[1], sectionId: 3 }],
    [moved[0], { ...moved[1], sectionId: null }],
    [moved[0], { ...moved[1], citations: [] }],
    [moved[0], { ...moved[1], citations: null }],
    [
      moved[0],
      { ...moved[1], citations: [...first.citations, ...first.citations] },
    ],
    [{ heading: first.heading, text: first.text }],
  ])
    expect((await change(invalid)).status).toBe(400);
  expect(append).not.toHaveBeenCalled();
  expect((await change(moved)).status).toBe(201);
  expect((await change(moved)).status).toBe(409);
  const reordered = [
    { ...moved[0], citations: second.citations },
    { ...moved[1], citations: first.citations },
  ];
  expect(
    (await (await request(author, `${path}?view=draft`)).json()).sections,
  ).toEqual(reordered);
  expect((await (await request(reader, path)).json()).sections).toEqual(
    original,
  );
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 3 })).status,
  ).toBe(201);
  expect((await (await request(reader, path)).json()).sections).toEqual(
    reordered,
  );
  const legacyEdits = reordered.map(({ heading, text }) => ({
    heading,
    text: `${text} Revised.`,
  }));
  expect(
    (
      await request(author, `${path}/edit`, {
        title: draft.title,
        stateVersion: 4,
        sections: legacyEdits,
      })
    ).status,
  ).toBe(201);
  expect(
    (await (await request(author, `${path}?view=draft`)).json()).sections,
  ).toEqual(
    reordered.map((section, index) => ({ ...section, ...legacyEdits[index] })),
  );
  expect(
    (await request(admin, `${path}/restore`, { stateVersion: 5, revision: 1 }))
      .status,
  ).toBe(201);
  expect(
    (await (await request(author, `${path}?view=draft`)).json()).sections,
  ).toEqual(original);
  expect((await (await request(reader, path)).json()).sections).toEqual(
    reordered,
  );
});

it('edits the section set without reusing deleted anchors or dropping source permissions', async () => {
  const { request, append, resolve } = await fixture();
  const path = `/${pageId}`;
  const original = draft.sections[0];
  const removed = { documentId: randomUUID(), reference };
  const replacement = { documentId: randomUUID(), reference };
  const newSource = { documentId: randomUUID(), reference };
  const sections = [
    original,
    {
      heading: 'Legacy procedure',
      text: 'Original steps.',
      citations: [removed],
    },
  ];
  expect((await request(author, '', { ...draft, sections })).status).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);

  const edited = {
    title: draft.title,
    stateVersion: 2,
    sections: [
      {
        heading: 'New procedure',
        text: 'Updated steps.',
        citations: [newSource],
      },
      {
        sectionId: 1,
        heading: original.heading,
        text: original.text,
        citations: [replacement],
      },
    ],
  };
  resolve.mockImplementation(async (id) => {
    if (id === replacement.documentId) throw new ForbiddenException();
    return { excerpt: 'accessible' };
  });
  expect((await request(author, `${path}/edit`, edited)).status).toBe(404);
  expect(append).not.toHaveBeenCalled();
  expect((await (await request(reader, path)).json()).sections).toEqual(
    sections,
  );
  resolve.mockResolvedValue({ excerpt: 'accessible' });

  expect((await request(author, `${path}/edit`, edited)).status).toBe(201);
  expect((await request(author, `${path}/edit`, edited)).status).toBe(409);
  expect(
    await (await request(author, `${path}?view=draft`)).json(),
  ).toMatchObject({
    sections: [{ ...edited.sections[0], sectionId: 9 }, edited.sections[1]],
    inputSources: [...original.citations, removed],
  });
  expect((await (await request(reader, path)).json()).sections).toEqual(
    sections,
  );
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 3 })).status,
  ).toBe(201);
  expect(
    (await (await request(reader, path)).json()).sections.map(
      ({ sectionId }: { sectionId: number }) => sectionId,
    ),
  ).toEqual([9, 1]);

  resolve.mockImplementation(async (id, _reference, viewer) => {
    if (id === removed.documentId && viewer.id === reader.id)
      throw new ForbiddenException();
    return { excerpt: 'accessible' };
  });
  expect((await request(reader, path)).status).toBe(404);
  expect((await request(author, `${path}?view=published`)).status).toBe(200);
});

it('keeps links private until publication and removes unreadable targets without changing the source page', async () => {
  const { request, resolve } = await fixture();
  const path = `/${pageId}`;
  expect((await request(author, '', draft)).status).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);
  expect(
    (
      await request(author, `${path}/edit`, {
        ...revisionInput(2),
        addRelatedPageIds: [pageId],
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(author, `${path}/edit`, {
        ...revisionInput(2),
        addRelatedPageIds: null,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(author, `${path}/edit`, {
        ...revisionInput(2),
        addRelatedPageIds: [randomUUID()],
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await request(author, `${path}/edit`, {
        ...revisionInput(2),
        addRelatedPageIds: [linkedPageId],
      })
    ).status,
  ).toBe(201);
  expect(
    (await (await request(reader, path)).json()).relatedPages,
  ).toBeUndefined();
  const links = [{ id: linkedPageId, title: 'Linked policy' }];
  expect(
    (await (await request(author, `${path}?view=draft`)).json()).relatedPages,
  ).toEqual(links);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 3 })).status,
  ).toBe(201);
  expect((await (await request(reader, path)).json()).relatedPages).toEqual(
    links,
  );
  resolve.mockImplementation(async (id, _reference, user) => {
    if (id === linkedDocumentId && user.id === reader.id)
      throw new ForbiddenException();
    return { excerpt: 'source' };
  });
  const hidden = await request(reader, path);
  expect(hidden.status).toBe(200);
  const body = await hidden.text();
  expect(body).not.toContain(linkedPageId);
  expect(body).not.toContain('Linked policy');
  expect(
    (
      await request(author, `${path}/edit`, {
        ...revisionInput(4),
        removeRelatedPageIds: [linkedPageId],
      })
    ).status,
  ).toBe(201);
  expect(
    (await (await request(author, `${path}?view=draft`)).json()).relatedPages,
  ).toBeUndefined();
  expect(
    (await request(admin, `${path}/restore`, { stateVersion: 5, revision: 2 }))
      .status,
  ).toBe(201);
  expect(
    (await (await request(author, `${path}?view=draft`)).json()).relatedPages,
  ).toEqual(links);
});

it('keeps the published version stable across editing and restores an older revision only to draft', async () => {
  const { request, append } = await fixture();
  const path = `/${pageId}`;
  const post = async (action: string, input: object, actor = admin) =>
    (await request(actor, `${path}/${action}`, input)).status;
  const read = async (suffix = '', actor = admin) =>
    (await request(actor, `${path}${suffix}`)).json();
  expect((await request(author, '', draft)).status).toBe(201);
  expect(await post('publish', {})).toBe(400);
  expect(await post('publish', { stateVersion: 1 })).toBe(201);
  expect(await post('edit', revisionInput(2), reader)).toBe(404);
  expect(await post('edit', revisionInput(1), author)).toBe(409);
  expect(
    await post(
      'edit',
      {
        ...revisionInput(2),
        sections: [
          {
            ...draft.sections[0],
            citations: [{ documentId, reference: { version: 2 } }],
          },
        ],
      },
      author,
    ),
  ).toBe(400);
  expect(
    await post(
      'edit',
      {
        ...revisionInput(2),
        sections: [...revisionInput(2).sections, ...revisionInput(2).sections],
      },
      author,
    ),
  ).toBe(400);
  expect(append).not.toHaveBeenCalled();
  expect(await post('edit', revisionInput(2), author)).toBe(201);
  expect(await post('publish', { stateVersion: 2 })).toBe(409);
  expect(await read('', reader)).toMatchObject({
    status: 'published',
    revision: 1,
  });
  expect((await request(reader, `${path}?view=draft`)).status).toBe(404);
  expect((await request(reader, `${path}/versions`)).status).toBe(404);
  expect((await request(reader, `${path}/versions/2`)).status).toBe(404);
  expect(await read('?view=draft', author)).toMatchObject({
    revision: 2,
    stateVersion: 3,
    sections: [
      {
        ...revisionInput(2).sections[0],
        citations: draft.sections[0].citations,
      },
    ],
  });
  expect(await post('publish', { stateVersion: 3 })).toBe(201);
  expect(await read('', reader)).toMatchObject({
    revision: 2,
    title: revisionInput(2).title,
  });
  expect(await read('/versions')).toMatchObject({
    stateVersion: 4,
    items: [
      { revision: 2, status: 'published' },
      { revision: 1, status: 'archived' },
    ],
  });
  const snapshot = await request(admin, `${path}/versions/1`);
  expect(snapshot.headers.get('cache-control')).toBe('private, no-store');
  expect(await snapshot.json()).toMatchObject({ title: draft.title.trim() });
  expect((await request(admin, `${path}/versions/2147483648`)).status).toBe(
    400,
  );
  expect((await request(admin, `${path}/versions?before=2`)).status).toBe(200);
  expect(await post('restore', { stateVersion: 4, revision: 1 }, author)).toBe(
    403,
  );
  expect(await post('restore', { stateVersion: 3, revision: 1 })).toBe(409);
  expect(await post('restore', { stateVersion: 4, revision: 1 })).toBe(201);
  expect(await read('?view=draft')).toMatchObject({
    revision: 3,
    title: draft.title.trim(),
    restoredFrom: 1,
    status: 'draft',
    publishedAt: null,
  });
  expect(await read('', reader)).toMatchObject({
    revision: 2,
    status: 'published',
  });
  expect(await post('withdraw', { stateVersion: 4 })).toBe(409);
  expect(await post('withdraw', { stateVersion: 5 })).toBe(201);
  expect((await request(reader, path)).status).toBe(404);
  expect(await read('?view=draft')).toMatchObject({
    revision: 3,
    status: 'draft',
  });
});

it('retains uncited model inputs through edits and restores, but allows withdrawal after revocation', async () => {
  const { request, resolve, append, withdraw } = await fixture();
  const first = { documentId, reference };
  const hidden = { documentId: randomUUID(), reference };
  const path = `/${pageId}`;
  expect(
    (
      await request(author, '/generate', {
        title: draft.title,
        sources: [first, hidden],
      })
    ).status,
  ).toBe(201);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 1 })).status,
  ).toBe(201);
  expect((await request(author, `${path}/edit`, revisionInput(2))).status).toBe(
    201,
  );
  expect(
    (await request(admin, `${path}/restore`, { stateVersion: 3, revision: 1 }))
      .status,
  ).toBe(201);
  expect(
    (await (await request(admin, `${path}?view=draft`)).json()).inputSources,
  ).toEqual([first, hidden]);
  expect(append).toHaveBeenCalledTimes(2);
  resolve.mockImplementation(async (id) => {
    if (id === hidden.documentId) throw new ForbiddenException();
    return { excerpt: 'accessible' };
  });
  expect((await request(admin, `${path}/versions/1`)).status).toBe(404);
  expect((await request(admin, `${path}/versions/3`)).status).toBe(404);
  expect((await request(author, `${path}/edit`, revisionInput(4))).status).toBe(
    404,
  );
  expect(
    (await request(admin, `${path}/restore`, { stateVersion: 4, revision: 1 }))
      .status,
  ).toBe(404);
  expect(
    (await request(admin, `${path}/publish`, { stateVersion: 4 })).status,
  ).toBe(404);
  expect(await (await request(admin, `${path}/versions`)).json()).toEqual({
    items: [],
    next: null,
    stateVersion: 4,
    hasDraft: true,
    hasPublication: true,
  });
  expect(
    (await request(author, `${path}/withdraw`, { stateVersion: 4 })).status,
  ).toBe(403);
  resolve.mockClear();
  expect(
    (await request(admin, `${path}/withdraw`, { stateVersion: 4 })).status,
  ).toBe(201);
  expect(withdraw).toHaveBeenCalledOnce();
  expect(resolve).not.toHaveBeenCalled();
});
