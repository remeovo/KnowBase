import type { Driver } from 'neo4j-driver';
import { expect, it, vi } from 'vitest';
import {
  readDeclaredNeighborhood,
  warmDeclaredNeighborhood,
} from './declared-neighborhood.reader';

const scope = { documentIds: ['visible'], generations: ['active'] };

function fixture() {
  const close = vi.fn();
  const run = vi.fn();
  const session = vi.fn(() => ({ run, close }));
  return { close, run, session, driver: { session } as unknown as Driver };
}

it('returns ordered candidates from a bounded, scoped read transaction', async () => {
  const { driver, session, run, close } = fixture();
  const candidate = {
    fromId: 'matrix.inbox',
    toId: 'matrix.vault',
    seedId: 'matrix.relay',
    kind: 'forwards-to',
  };
  run.mockResolvedValue({
    records: [{ get: (key: keyof typeof candidate) => candidate[key] }],
  });
  await expect(
    readDeclaredNeighborhood(driver, 'relay', 4, scope),
  ).resolves.toEqual([candidate]);
  expect(session).toHaveBeenCalledWith({ defaultAccessMode: 'READ' });
  const [statement, parameters, options] = run.mock.calls[0];
  expect(statement.match(/MATCH path=/g)).toHaveLength(2);
  expect(statement.match(/edge\.documentId IN \$documentIds/g)).toHaveLength(2);
  expect(statement.match(/edge\.generation IN \$generations/g)).toHaveLength(2);
  expect(statement.match(/edge\.supportChunkId IS NOT NULL/g)).toHaveLength(2);
  expect(statement).toContain('){1,3}');
  expect(statement).toContain('start.endpoints[0..24]');
  for (const property of ['seed.id', 'anchor.fromAlias', 'anchor.toAlias'])
    expect(statement).toContain(`${property} CONTAINS $query`);
  expect(statement.match(/anchor\.documentId IN \$documentIds/g)).toHaveLength(
    3,
  );
  expect(statement.match(/anchor\.generation IN \$generations/g)).toHaveLength(
    3,
  );
  expect(statement.match(/anchor\.supportChunkId IS NOT NULL/g)).toHaveLength(
    3,
  );
  expect(parameters).toEqual({
    ...scope,
    query: 'relay',
    kinds: ['forwards-to', 'archives-to'],
  });
  expect(options).toEqual({ timeout: 900 });
  expect(close).toHaveBeenCalledOnce();
});

it('does not combine both sides when only one hop is allowed', async () => {
  const { driver, run } = fixture();
  run.mockResolvedValue({ records: [] });
  await expect(
    readDeclaredNeighborhood(driver, 'relay', 0, scope),
  ).resolves.toEqual([]);
  const [statement] = run.mock.calls[0];
  expect(statement).toContain('){1,1}');
  expect(statement).not.toContain('start.endpoints');
});

it('propagates read failures after closing the session', async () => {
  const { driver, run, close } = fixture();
  run.mockRejectedValue(Error('database unavailable'));
  await expect(
    readDeclaredNeighborhood(driver, 'relay', 3, scope),
  ).rejects.toThrow('database unavailable');
  expect(close).toHaveBeenCalledOnce();
});

it('warms the exact live query variants with read-only EXPLAIN and no source data', async () => {
  const { driver, run, close } = fixture();
  run.mockResolvedValue({ records: [] });
  await warmDeclaredNeighborhood(driver, performance.now() + 6500);
  expect(run).toHaveBeenCalledTimes(3);
  expect(close).toHaveBeenCalledOnce();
  const warmups = [...run.mock.calls];
  for (const [index, hops] of [2, 3, 1].entries()) {
    await readDeclaredNeighborhood(driver, 'relay', hops, scope);
    const [liveStatement] = run.mock.lastCall!;
    expect(warmups[index][0]).toBe(`EXPLAIN ${liveStatement}`);
    expect(warmups[index][1].documentIds).toEqual(['knowbase-plan-warmup']);
  }
});

it('stops warming after the startup deadline even when a query finishes late', async () => {
  const { driver, run, close } = fixture();
  vi.useFakeTimers({ toFake: ['performance'] });
  try {
    run.mockImplementation(async () => vi.advanceTimersByTime(10));
    await warmDeclaredNeighborhood(driver, 10);
    expect(run).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
