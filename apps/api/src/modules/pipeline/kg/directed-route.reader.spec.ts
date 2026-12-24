import type { Driver } from 'neo4j-driver';
import { expect, it, vi } from 'vitest';
import { readDirectedRoutes } from './directed-route.reader';
import { NATURAL_ROUTE_KINDS } from './natural-route-facts';

function routeDriver() {
  const close = vi.fn();
  const run = vi.fn().mockResolvedValue({ records: [] });
  return {
    driver: { session: () => ({ run, close }) } as unknown as Driver,
    close,
    run,
  };
}

const scope = { documentIds: ['visible'], generations: ['current'] };

it('keeps production on the declared relation kinds and passes pilot kinds separately', async () => {
  const { driver, run, close } = routeDriver();
  expect(await readDirectedRoutes(driver, 'from', 'to', scope)).toEqual([]);
  expect(run).toHaveBeenLastCalledWith(
    expect.stringContaining('edge.kind IN $kinds'),
    { ...scope, from: 'from', to: 'to', kinds: ['forwards-to', 'archives-to'] },
    { timeout: 1200 },
  );
  await readDirectedRoutes(driver, 'from', 'to', scope, NATURAL_ROUTE_KINDS);
  expect(run).toHaveBeenLastCalledWith(
    expect.any(String),
    { ...scope, from: 'from', to: 'to', kinds: ['stored-in', 'reused-by'] },
    { timeout: 1200 },
  );
  expect(close).toHaveBeenCalledTimes(2);
});

it('closes the read session when Neo4j fails', async () => {
  const { driver, run, close } = routeDriver();
  run.mockRejectedValueOnce(new Error('graph failed'));
  await expect(readDirectedRoutes(driver, 'from', 'to', scope)).rejects.toThrow(
    'graph failed',
  );
  expect(close).toHaveBeenCalledOnce();
});
