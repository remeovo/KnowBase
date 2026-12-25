import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { expect, it, vi } from 'vitest';
import type { AuthUser } from '../auth/auth.types';
import type { DirectedRouteEvidenceService } from './directed-route-evidence.service';
import { LookupGraphRouteDto } from './dto/lookup-graph-route.dto';
import { GraphRouteLookupService } from './graph-route-lookup.service';

const query = {
  fromId: 'ops.atlas',
  toId: 'ops.vault',
  kind: 'forwards-to',
} as const;
const user = { id: 'reader' } as AuthUser;
const first =
  'Route: [ops.atlas|AtlasDesk] -forwards-to-> [ops.relay|RelayHub]';
const second = 'Route: [ops.relay|RelayCore] -forwards-to-> [ops.vault|Vault]';
const sourceReference = {
  contentId: 'content',
  version: 2,
  generation: 'rag',
  chunkIndex: 0,
};
const support = {
  quote: 'A reviewed sentence supporting the relationship.',
  sourceReference: { ...sourceReference, chunkIndex: 1 },
};

function linked(quote: string) {
  return {
    edge: { quote },
    support,
    source: {
      documentId: 'doc',
      title: '手册',
      content: `${quote}\n\nNot part of the response.`,
      sourceReference,
    },
  };
}

function fixture(flag: string | null = 'true') {
  const readDeclared = vi
    .fn()
    .mockResolvedValue([linked(first), linked(second)]);
  const service = new GraphRouteLookupService(
    new ConfigService(
      flag === null ? {} : { GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED: flag },
    ),
    { readDeclared } as unknown as DirectedRouteEvidenceService,
  );
  return { service, readDeclared };
}

it('enables direct lookup when the deployment has no explicit override', async () => {
  vi.stubEnv('GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED', undefined);
  try {
    const { service } = fixture(null);
    expect((await service.lookup(query, user)).hops).toHaveLength(2);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('returns ordered exact quotes, stable ids and RAG source references only', async () => {
  const { service, readDeclared } = fixture();
  expect(await service.lookup(query, user)).toEqual({
    ...query,
    hops: [
      {
        fromId: 'ops.atlas',
        toId: 'ops.relay',
        quote: first,
        title: '手册',
        documentId: 'doc',
        sourceReference,
        support,
      },
      {
        fromId: 'ops.relay',
        toId: 'ops.vault',
        quote: second,
        title: '手册',
        documentId: 'doc',
        sourceReference,
        support,
      },
    ],
  });
  expect(readDeclared).toHaveBeenCalledWith(
    query.fromId,
    query.toId,
    query.kind,
    user,
    expect.any(AbortSignal),
    undefined,
  );
});

it.each(
  [
    [],
    [linked(first)],
    [linked(first), { ...linked(second), support: null }],
    [linked(second), linked(first)],
    [linked(first), linked(second.replace('forwards-to', 'archives-to'))],
    [linked(first), linked(second.replace('ops.relay|', 'ops.other|'))],
    [linked(first), linked('A prose sentence indexed as a route.')],
    [linked(first), linked(second.replace('ops.vault|', 'ops.atlas|'))],
  ].map((evidence) => ({ evidence })),
)('sends no partial hops for invalid evidence %#', async ({ evidence }) => {
  const { service, readDeclared } = fixture();
  readDeclared.mockResolvedValueOnce(evidence);
  expect(await service.lookup(query, user)).toEqual({ ...query, hops: [] });
});

it('rejects a disabled feature and invalid endpoint pairs before any lookup', async () => {
  const disabled = fixture('false');
  await expect(disabled.service.lookup(query, user)).rejects.toMatchObject({
    status: 404,
  });
  expect(disabled.readDeclared).not.toHaveBeenCalled();
  const { service, readDeclared } = fixture();
  for (const toId of ['ops.atlas', 'other.vault']) {
    await expect(
      service.lookup({ ...query, toId }, user),
    ).rejects.toMatchObject({ status: 400 });
  }
  expect(readDeclared).not.toHaveBeenCalled();
});

it('distinguishes dependency failure and a bounded timeout from no path', async () => {
  const { service, readDeclared } = fixture();
  readDeclared.mockRejectedValueOnce(new Error('private dependency detail'));
  await expect(service.lookup(query, user)).rejects.toMatchObject({
    status: 503,
    message: 'Search dependencies temporarily unavailable',
  });
  vi.useFakeTimers();
  try {
    readDeclared.mockImplementationOnce(() => new Promise(() => {}));
    const pending = expect(service.lookup(query, user)).rejects.toMatchObject({
      status: 503,
    });
    await vi.advanceTimersByTimeAsync(5000);
    await pending;
    expect(readDeclared.mock.lastCall?.[4].aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('requires stable IDs, one supported kind and no undeclared query fields', async () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const parse = (value: object) =>
    pipe.transform(value, { type: 'query', metatype: LookupGraphRouteDto });
  expect(await parse(query)).toEqual(query);
  for (const invalid of [
    { ...query, fromId: 'AtlasDesk' },
    { ...query, fromId: 'ops.atlas\n' },
    { ...query, fromId: [query.fromId, query.fromId] },
    { ...query, kind: 'links-to' },
    { fromId: query.fromId, toId: query.toId },
    { ...query, question: 'an unrelated search' },
  ]) {
    await expect(parse(invalid)).rejects.toMatchObject({ status: 400 });
  }
});
