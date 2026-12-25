import { ConfigService } from '@nestjs/config';
import { afterEach, expect, it, vi } from 'vitest';
import type { AuthUser } from '../auth/auth.types';
import type { DocumentQueryService } from '../documents/document-query.service';
import type { GraphIndexService } from '../pipeline/kg/graph-index.service';
import { GraphDiscoveryService } from './graph-discovery.service';
import { mergeGraphDiscovery, routeSearchPath } from './graph-route-discovery';
import type { GraphRouteLookupService } from './graph-route-lookup.service';
import type { KnowledgeGraphQueryService } from './knowledge-graph-query.service';

const user = { id: 'reader' } as AuthUser;
const query = { query: ' Inbox ', maxHops: 2, limit: 12 };
const candidate = {
  fromId: 'ops.inbox',
  toId: 'ops.vault',
  kind: 'forwards-to',
  seedId: 'ops.inbox',
} as const;
const reference = {
  version: 2,
  generation: 'current',
  chunkIndex: 1,
  contentId: 'body',
};
const route = {
  ...candidate,
  hops: [
    {
      ...candidate,
      title: 'Guide',
      documentId: 'doc',
      quote: 'Route: [ops.inbox|Inbox] -forwards-to-> [ops.vault|Vault]',
      sourceReference: { ...reference, chunkIndex: 0 },
      support: {
        quote: 'Inbox forwards messages to Vault.',
        sourceReference: reference,
      },
    },
  ],
};
const seed = { key: 'old-inbox', name: 'Inbox', type: 'Tool' };
const entities = [seed, { key: 'old-vault', name: 'Vault', type: 'Tool' }];
const legacyPath = {
  seed,
  entities,
  relations: [
    {
      key: 'old-edge',
      type: '相关',
      documentId: 'doc',
      documentVersion: 2,
      chunkId: 'old',
    },
  ],
};
const base = { query: 'Inbox', maxHops: 2, items: [legacyPath] };

function fixture(enabled: boolean | null = true) {
  const legacy = { search: vi.fn().mockResolvedValue(base) };
  const documents = {
    findPublishedByIds: vi.fn().mockResolvedValue([{ id: 'doc', version: 2 }]),
    findVisiblePublishedScope: vi
      .fn()
      .mockResolvedValue([{ documentId: 'doc', version: 2 }]),
  };
  const graph = {
    declaredNeighborhood: vi.fn().mockResolvedValue([candidate]),
    warmDeclaredNeighborhood: vi.fn().mockResolvedValue(undefined),
  };
  const routes = { read: vi.fn().mockResolvedValue(route) };
  return {
    legacy,
    graph,
    routes,
    documents,
    service: new GraphDiscoveryService(
      new ConfigService(
        enabled === null
          ? {}
          : { GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED: String(enabled) },
      ),
      legacy as unknown as KnowledgeGraphQueryService,
      documents as unknown as DocumentQueryService,
      graph as unknown as GraphIndexService,
      routes as unknown as GraphRouteLookupService,
    ),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('enables graph discovery when the deployment has no explicit override', async () => {
  vi.stubEnv('GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED', undefined);
  const { service } = fixture(null);
  expect((await service.search(query, user)).items).toHaveLength(2);
});

it('warms enabled lookup before startup and skips warmup when rolled back', async () => {
  const enabled = fixture();
  const disabled = fixture(false);
  await enabled.service.onApplicationBootstrap();
  await disabled.service.onApplicationBootstrap();
  expect(enabled.graph.warmDeclaredNeighborhood).toHaveBeenCalledOnce();
  expect(disabled.graph.warmDeclaredNeighborhood).not.toHaveBeenCalled();
});

it('does not block startup on an unavailable graph', async () => {
  vi.useFakeTimers();
  const { service, graph } = fixture();
  graph.warmDeclaredNeighborhood.mockImplementation(
    () => new Promise(() => {}),
  );
  const startup = service.onApplicationBootstrap();
  await vi.advanceTimersByTimeAsync(6500);
  await expect(startup).resolves.toBeUndefined();
});

it('combines authorized reviewed paths and unchanged legacy results under one limit', async () => {
  const { service, graph } = fixture();
  const result = await service.search(query, user);
  expect(graph.declaredNeighborhood).toHaveBeenCalledWith(
    'inbox',
    2,
    [{ documentId: 'doc', version: 2 }],
    expect.any(AbortSignal),
    expect.any(Number),
  );
  expect(result.items).toHaveLength(2);
  expect(result.items[0].relations[0].source).toEqual({
    quote: route.hops[0].support.quote,
    reference,
  });
  expect(result.items[1]).toBe(legacyPath);
  expect(
    (await service.search({ ...query, limit: 1 }, user)).items,
  ).toHaveLength(1);
});

it.each([true, false])(
  'drops paths with a changed or hidden source before returning, with route discovery enabled=%s',
  async (enabled) => {
    const { service, legacy, documents } = fixture(enabled);
    const revokedPath = {
      ...legacyPath,
      relations: [
        legacyPath.relations[0],
        { ...legacyPath.relations[0], documentId: 'revoked' },
      ],
    };
    const visiblePath = {
      ...legacyPath,
      relations: [{ ...legacyPath.relations[0], documentId: 'current' }],
    };
    legacy.search.mockResolvedValueOnce({
      ...base,
      items: [revokedPath, visiblePath],
    });
    documents.findPublishedByIds.mockResolvedValueOnce([
      { id: 'doc', version: 3 },
      { id: 'current', version: 2 },
    ]);
    expect((await service.search(query, user)).items).toEqual([visiblePath]);
    expect(documents.findPublishedByIds).toHaveBeenCalledWith(
      expect.arrayContaining(['revoked', 'doc', 'current']),
      user,
    );
  },
);

it('keeps legacy results when disabled, a reviewed path is ambiguous, or its dependency fails', async () => {
  const disabled = fixture(false);
  expect(await disabled.service.search(query, user)).toEqual(base);
  expect(disabled.graph.declaredNeighborhood).not.toHaveBeenCalled();
  const { service, routes, graph } = fixture();
  routes.read.mockResolvedValueOnce({ ...route, hops: [] });
  expect(await service.search(query, user)).toEqual(base);
  expect(service.reviewStats()).toMatchObject({
    reviewFailure: 0,
    candidateFailure: 0,
  });
  graph.declaredNeighborhood.mockRejectedValueOnce(Error('graph read failed'));
  expect(await service.search(query, user)).toEqual(base);
  expect(service.reviewStats()).toMatchObject({
    reviewFailure: 1,
    candidateFailure: 0,
  });
});

it('shares a fresh candidate scope and keeps a verified path when a sibling fails', async () => {
  const { service, routes, graph, documents } = fixture();
  const freshScope = [{ documentId: 'doc', version: 3 }];
  documents.findVisiblePublishedScope
    .mockResolvedValueOnce([{ documentId: 'doc', version: 2 }])
    .mockResolvedValueOnce(freshScope);
  graph.declaredNeighborhood.mockResolvedValueOnce([
    { ...candidate, toId: 'ops.queue' },
    candidate,
  ]);
  routes.read.mockRejectedValueOnce(Error('candidate read failed'));
  const result = await service.search(query, user);
  expect(documents.findVisiblePublishedScope).toHaveBeenCalledTimes(2);
  expect(routes.read).toHaveBeenCalledTimes(2);
  const [first, second] = routes.read.mock.calls.map((call) => call[3]);
  expect(first.scope).toBe(freshScope);
  expect(second).toBe(first);
  expect(result.items).toEqual([
    routeSearchPath(candidate, route, 2, 'inbox'),
    legacyPath,
  ]);
  expect(service.reviewStats()).toMatchObject({
    reviewFailure: 0,
    candidateFailure: 1,
  });
});

it.each(['   ', 'x'.repeat(82)])(
  'skips reviewed lookup for unsupported search text %j',
  async (text) => {
    const { service, documents, graph, routes } = fixture();
    expect(await service.search({ ...query, query: text }, user)).toEqual(base);
    expect(documents.findVisiblePublishedScope).not.toHaveBeenCalled();
    expect(graph.declaredNeighborhood).not.toHaveBeenCalled();
    expect(routes.read).not.toHaveBeenCalled();
  },
);

it('returns legacy results within the fusion budget and aborts unfinished review', async () => {
  vi.useFakeTimers();
  const { service, routes } = fixture();
  routes.read.mockImplementation(() => new Promise(() => {}));
  const result = service.search(query, user);
  await vi.advanceTimersByTimeAsync(1800);
  expect(await result).toEqual(base);
  expect(routes.read.mock.lastCall?.[2].aborted).toBe(true);
});

it('keeps completed paths in candidate order and excludes late paths at the deadline', async () => {
  vi.useFakeTimers();
  const { service, legacy, routes, graph } = fixture();
  legacy.search.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(base), 2100)),
  );
  const alternative = { ...candidate, toId: 'ops.queue' };
  const alternateRoute = {
    ...route,
    ...alternative,
    hops: [
      {
        ...route.hops[0],
        ...alternative,
        quote: 'Route: [ops.inbox|Inbox] -forwards-to-> [ops.queue|Queue]',
      },
    ],
  };
  const late = { ...candidate, toId: 'ops.archive' };
  const lateRoute = {
    ...route,
    ...late,
    hops: [
      {
        ...route.hops[0],
        ...late,
        quote: 'Route: [ops.inbox|Inbox] -forwards-to-> [ops.archive|Archive]',
      },
    ],
  };
  graph.declaredNeighborhood.mockResolvedValueOnce([
    alternative,
    late,
    candidate,
  ]);
  routes.read
    .mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(alternateRoute), 100),
        ),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => setTimeout(() => resolve(lateRoute), 2000)),
    );
  const result = service.search(query, user);
  await vi.advanceTimersByTimeAsync(1800);
  expect(routes.read.mock.calls[1][2].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(300);
  const expected = [
    routeSearchPath(alternative, alternateRoute, 2, 'inbox'),
    routeSearchPath(candidate, route, 2, 'inbox'),
    legacyPath,
  ];
  expect((await result).items).toEqual(expected);
});

it('does not start graph lookup if the document scope arrives after the deadline', async () => {
  vi.useFakeTimers();
  const { service, documents, graph, routes } = fixture();
  documents.findVisiblePublishedScope.mockImplementationOnce(
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve([{ documentId: 'doc', version: 2 }]), 2000),
      ),
  );
  const result = service.search(query, user);
  await vi.advanceTimersByTimeAsync(1800);
  expect(await result).toEqual(base);
  await vi.advanceTimersByTimeAsync(200);
  expect(graph.declaredNeighborhood).not.toHaveBeenCalled();
  expect(routes.read).not.toHaveBeenCalled();
});

it('cancels review without waiting for the deadline when legacy lookup fails', async () => {
  vi.useFakeTimers();
  const { service, legacy, routes } = fixture();
  legacy.search.mockImplementationOnce(
    () =>
      new Promise((_, reject) =>
        setTimeout(() => reject(Error('legacy failed')), 30),
      ),
  );
  routes.read.mockImplementationOnce(() => new Promise(() => {}));
  const failed = expect(service.search(query, user)).rejects.toThrow(
    'legacy failed',
  );
  await vi.advanceTimersByTimeAsync(30);
  await failed;
  expect(routes.read.mock.lastCall?.[2].aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds waiting and retains active slots until a timed-out review actually settles', async () => {
  vi.useFakeTimers();
  const { service, documents, graph, routes } = fixture();
  routes.read.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(route), 2000)),
  );
  const admitted = Array.from({ length: 8 }, () => service.search(query, user));
  await vi.advanceTimersByTimeAsync(0);
  expect(routes.read).toHaveBeenCalledTimes(8);
  const queued = Array.from({ length: 8 }, () => service.search(query, user));
  const overflow = Array.from({ length: 4 }, () => service.search(query, user));
  expect(await Promise.all(overflow)).toEqual(Array(4).fill(base));
  expect(service.reviewStats()).toMatchObject({
    queueFull: 4,
    queueExpired: 0,
  });
  await vi.advanceTimersByTimeAsync(500);
  expect(await Promise.all(queued)).toEqual(Array(8).fill(base));
  await vi.advanceTimersByTimeAsync(1300);
  expect(await Promise.all(admitted)).toEqual(Array(8).fill(base));
  expect(documents.findVisiblePublishedScope).toHaveBeenCalledTimes(16);
  expect(graph.declaredNeighborhood).toHaveBeenCalledTimes(8);
  expect(vi.getTimerCount()).toBe(8);
  expect(service.reviewStats()).toMatchObject({
    admitted: 8,
    queueFull: 4,
    queueExpired: 8,
    reviewDeadline: 8,
  });
  const recovery = service.search(query, user);
  await vi.advanceTimersByTimeAsync(0);
  expect(routes.read).toHaveBeenCalledTimes(8);
  routes.read.mockResolvedValue(route);
  await vi.advanceTimersByTimeAsync(200);
  expect((await recovery).items).toEqual([
    routeSearchPath(candidate, route, 2, 'inbox'),
    legacyPath,
  ]);
  expect(routes.read).toHaveBeenCalledTimes(9);
  expect(vi.getTimerCount()).toBe(0);
});

it('gives queued work only the remainder of its original deadline', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'performance'],
  });
  const { service, routes, graph } = fixture();
  routes.read.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(route), 400)),
  );
  routes.read.mockImplementation(() => new Promise(() => {}));
  const requests = Array.from({ length: 9 }, () => service.search(query, user));
  await vi.advanceTimersByTimeAsync(400);
  expect(routes.read).toHaveBeenCalledTimes(9);
  expect(graph.declaredNeighborhood.mock.lastCall?.[4]).toBe(1500);
  expect(routes.read.mock.lastCall?.[2].aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1400);
  expect(routes.read.mock.lastCall?.[2].aborted).toBe(true);
  expect(await requests.at(-1)).toEqual(base);
});

it('releases review slots when scope lookup fails', async () => {
  const { service, documents, graph } = fixture();
  const lookup = documents.findVisiblePublishedScope.getMockImplementation()!;
  documents.findVisiblePublishedScope.mockRejectedValue(Error('scope failed'));
  const requests = Array.from({ length: 8 }, () => service.search(query, user));
  expect(await Promise.all(requests)).toEqual(Array(8).fill(base));
  expect(graph.declaredNeighborhood).not.toHaveBeenCalled();
  documents.findVisiblePublishedScope.mockImplementation(lookup);
  expect((await service.search(query, user)).items).toHaveLength(2);
});

it('rejects a stale seed alias and does not automatically merge paths by display name', () => {
  expect(routeSearchPath(candidate, route, 2, 'stale-alias')).toBeNull();
  const reviewed = routeSearchPath(candidate, route, 2, 'inbox')!;
  const differentSource = {
    ...reviewed,
    relations: reviewed.relations.map((relation) => ({
      ...relation,
      documentVersion: 3,
    })),
  };
  const equivalent = {
    ...legacyPath,
    relations: [{ ...legacyPath.relations[0], type: '转发' }],
  };
  expect(mergeGraphDiscovery([equivalent], [reviewed], 12)).toEqual([
    { ...reviewed, seed, entities },
  ]);
  expect(mergeGraphDiscovery([equivalent], [differentSource], 12)).toEqual([
    differentSource,
    equivalent,
  ]);
  expect(
    mergeGraphDiscovery(
      [equivalent],
      [
        reviewed,
        {
          ...reviewed,
          seed: { ...reviewed.seed, key: 'route:other.inbox' },
        },
      ],
      12,
    ),
  ).toHaveLength(3);
});
