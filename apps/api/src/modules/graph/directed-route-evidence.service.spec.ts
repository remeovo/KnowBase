import { expect, it, vi } from 'vitest';
import {
  DirectedRouteEvidenceService,
  routeEndpoints,
} from './directed-route-evidence.service';
import type { AuthUser } from '../auth/auth.types';
import { DiscoveryRouteProofReads } from './discovery-route-proof-reads';

const question = 'AtlasDesk 到 RelayHub 的工单流转路径？';
const user = { id: 'reader' } as AuthUser;
const quote =
  'Route: [ops.atlas|AtlasDesk] -forwards-to-> [ops.relay|RelayHub]';

function fixture() {
  const document = {
    id: 'doc',
    version: 1,
    contentId: 'content',
    title: '手册',
  };
  const graph = {
    directedRoutes: vi.fn().mockResolvedValue([
      [
        {
          documentId: 'doc',
          version: 1,
          generation: 'kg',
          chunkId: 'doc:v1:c0:kg',
          quote,
        },
      ],
    ]),
  };
  const documents = {
    findVisiblePublishedScope: vi
      .fn()
      .mockResolvedValue([{ documentId: 'doc', version: 1 }]),
    findPublishedByIds: vi.fn().mockResolvedValue([document]),
  };
  const generations = {
    active: vi.fn().mockImplementation(async (pipeline) => [pipeline]),
  };
  const vector = {
    sourceEvidence: vi.fn().mockResolvedValue({ content: quote }),
  };
  const service = new DirectedRouteEvidenceService(
    documents as any,
    graph as any,
    generations as any,
    vector as any,
  );
  return { graph, documents, generations, vector, service };
}

it('requires an unambiguous ordered endpoint pair and a route question', () => {
  expect(routeEndpoints(question)).toEqual(['atlasdesk', 'relayhub']);
  expect(routeEndpoints('AtlasDesk 和 RelayHub 是什么？')).toBeNull();
  expect(routeEndpoints('AtlasDesk 到 AtlasDesk 的路径？')).toBeNull();
  expect(
    routeEndpoints('AtlasDesk 到 RelayHub、RelayHub 到 NorthVault 的路径？'),
  ).toBeNull();
});

it('rehydrates a locatable RAG source and binds both active generations', async () => {
  const { service, graph } = fixture();
  const [item] = await service.read(question, user);
  expect(graph.directedRoutes).toHaveBeenCalledWith(
    'atlasdesk',
    'relayhub',
    [{ documentId: 'doc', version: 1 }],
    { signal: undefined },
  );
  expect(item.sourceReference).toEqual({
    version: 1,
    contentId: 'content',
    generation: 'rag',
    chunkIndex: 0,
  });
  expect(
    item.sourceIndexRevisions?.map(({ generation }) => generation),
  ).toEqual(['kg', 'rag']);
});

it('abandons a path when any link is stale or no longer backed by an exact original', async () => {
  const { service, generations, vector } = fixture();
  generations.active
    .mockResolvedValueOnce(['rag'])
    .mockResolvedValueOnce(['new-kg']);
  expect(await service.read(question, user)).toEqual([]);
  vector.sourceEvidence.mockResolvedValueOnce({
    content: `Unavailable: ${quote}`,
  });
  expect(await service.read(question, user)).toEqual([]);
});

it('rejects a previously indexed declaration when the active source contains it only as an example', async () => {
  const { service, vector } = fixture();
  vector.sourceEvidence.mockResolvedValue({
    content: `~~~text\n${quote}\n~~~`,
  });
  expect(await service.read(question, user)).toEqual([]);
});

it('does not begin graph traversal if visibility read completes after cancellation', async () => {
  const { service, graph, documents } = fixture();
  const controller = new AbortController();
  documents.findVisiblePublishedScope.mockImplementationOnce(async () => {
    controller.abort(new Error('route budget expired'));
    return [{ documentId: 'doc', version: 1 }];
  });
  await expect(service.read(question, user, controller.signal)).rejects.toThrow(
    'route budget expired',
  );
  expect(graph.directedRoutes).not.toHaveBeenCalled();
});

const supportQuote = 'AtlasDesk forwards each approved request to RelayHub.';
const annotated = `${quote}\nRoute-Support: ${supportQuote}`;

function supported() {
  const setup = fixture();
  const edge = {
    documentId: 'doc',
    version: 1,
    generation: 'kg',
    chunkId: 'doc:v1:c0:kg',
    quote,
    supportChunkId: 'doc:v1:c1:kg',
    supportQuote,
  };
  setup.graph.directedRoutes.mockResolvedValue([[edge]]);
  setup.vector.sourceEvidence.mockImplementation(
    async (_id, _version, _generation, index) => ({
      content: index === 0 ? annotated : supportQuote,
    }),
  );
  const read = () =>
    setup.service.readDeclared(
      'ops.atlas',
      'ops.relay',
      'forwards-to',
      user,
      new AbortController().signal,
    );
  return { ...setup, edge, read };
}

it('reads support by the same RAG generation but a different chunk reference', async () => {
  const { read, vector } = supported();
  const [actual] = await read();
  expect(actual.source.sourceReference.chunkIndex).toBe(0);
  expect(actual.support).toEqual({
    quote: supportQuote,
    sourceReference: { ...actual.source.sourceReference, chunkIndex: 1 },
  });
  expect(vector.sourceEvidence).toHaveBeenLastCalledWith('doc', 1, 'rag', 1);
});

it('reuses the candidate scope only for traversal and still rejects revoked sources', async () => {
  const { service, graph, documents } = supported();
  const scope = [{ documentId: 'doc', version: 1 }];
  const proof = new DiscoveryRouteProofReads(scope);
  const signal = new AbortController().signal;
  const original = await documents.findPublishedByIds();
  documents.findPublishedByIds
    .mockClear()
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce([]);
  await expect(
    service.readDeclared(
      'ops.atlas',
      'ops.relay',
      'forwards-to',
      user,
      signal,
      proof,
    ),
  ).resolves.toEqual([]);
  expect(documents.findVisiblePublishedScope).not.toHaveBeenCalled();
  expect(documents.findPublishedByIds.mock.calls).toEqual([
    [['doc'], user],
    [['doc'], user],
  ]);
  expect(graph.directedRoutes).toHaveBeenCalledWith(
    'ops.atlas',
    'ops.relay',
    scope,
    {
      kinds: ['forwards-to'],
      matchById: true,
      signal,
      resolveActiveGenerations: expect.any(Function),
    },
  );
});

it('reads overlapping candidate proof once and rechecks each candidate against current state', async () => {
  const { service, documents, generations, vector } = supported();
  const proof = new DiscoveryRouteProofReads([
    { documentId: 'doc', version: 1 },
  ]);
  const signal = new AbortController().signal;
  const read = (reads: DiscoveryRouteProofReads) =>
    service.readDeclared(
      'ops.atlas',
      'ops.relay',
      'forwards-to',
      user,
      signal,
      reads,
    );
  const first = await read(proof);
  expect(first).toHaveLength(1);
  generations.active.mockImplementation(async (pipeline) =>
    pipeline === 'rag' ? ['new-rag'] : [pipeline],
  );
  expect(await read(proof)).toEqual([]);
  expect(vector.sourceEvidence.mock.calls.map((call) => call[3])).toEqual([
    0, 1,
  ]);
  expect(documents.findPublishedByIds).toHaveBeenCalledTimes(3);
  expect(generations.active.mock.calls.map((call) => call[0])).toEqual([
    'rag',
    'kg',
    'rag',
    'kg',
    'rag',
  ]);
  const nextProof = new DiscoveryRouteProofReads(proof.scope);
  const next = await read(nextProof);
  expect(next[0].source.sourceReference.generation).toBe('new-rag');
  expect(vector.sourceEvidence).toHaveBeenCalledTimes(4);
});

it('waits for concurrent source reads to drain before surfacing a sibling failure', async () => {
  const { graph, edge, documents, read } = supported();
  graph.directedRoutes.mockResolvedValue([[edge, edge]]);
  const pending = Promise.withResolvers<[]>();
  const bothStarted = Promise.withResolvers<void>();
  documents.findPublishedByIds
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockImplementationOnce(() => {
      bothStarted.resolve();
      return pending.promise;
    });
  const settled = vi.fn();
  const result = read();
  void result.then(settled, settled);
  await bothStarted.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(settled).not.toHaveBeenCalled();
  pending.resolve([]);
  await expect(result).rejects.toThrow('unavailable');
});

it.each([null, 'other-doc:v1:c1:kg', 'doc:v2:c1:kg', 'doc:v1:c1:stale'])(
  'refuses a missing or foreign supporting chunk: %s',
  async (supportChunkId) => {
    const { graph, edge, read, vector } = supported();
    graph.directedRoutes.mockResolvedValue([[{ ...edge, supportChunkId }]]);
    expect(await read()).toEqual([]);
    expect(vector.sourceEvidence).toHaveBeenCalledOnce();
  },
);

it('fails closed if the original goes missing, the marker changes, or the RAG head moves', async () => {
  const { read, vector, generations } = supported();
  vector.sourceEvidence
    .mockResolvedValueOnce({ content: annotated })
    .mockResolvedValueOnce({ content: `> ${supportQuote}` });
  expect(await read()).toEqual([]);
  vector.sourceEvidence.mockResolvedValueOnce({ content: quote });
  expect(await read()).toEqual([]);
  generations.active
    .mockResolvedValueOnce(['rag'])
    .mockResolvedValueOnce(['kg'])
    .mockResolvedValueOnce(['new-rag']);
  expect(await read()).toEqual([]);
});
