// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { graphApi } from './api';

const query = {
  fromId: 'ops.inbox',
  toId: 'ops.queue',
  kind: 'forwards-to',
} as const;
const signal = new AbortController().signal;

afterEach(() => vi.unstubAllGlobals());

it('rejects older responses that have only a declaration, without crashing the graph page', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        ...query,
        hops: [{ quote: 'Route: declaration only' }],
      }),
    ),
  );
  await expect(graphApi.lookupRoute(query, signal)).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
  });
});

it('keeps empty responses valid and propagates cancellation to fetch', async () => {
  const request = vi
    .fn()
    .mockResolvedValue(Response.json({ ...query, hops: [] }));
  vi.stubGlobal('fetch', request);
  await expect(graphApi.lookupRoute(query, signal)).resolves.toEqual({
    ...query,
    hops: [],
  });
  expect(request).toHaveBeenCalledWith(
    '/api/v1/graph/route?fromId=ops.inbox&toId=ops.queue&kind=forwards-to',
    expect.objectContaining({ signal }),
  );
});
