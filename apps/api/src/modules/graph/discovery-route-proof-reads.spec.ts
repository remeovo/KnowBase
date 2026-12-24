import { expect, it, vi } from 'vitest';
import { DiscoveryRouteProofReads } from './discovery-route-proof-reads';

it('shares chunk reads only for the exact document, version, generation and index', async () => {
  const proof = new DiscoveryRouteProofReads([]);
  const read = vi.fn().mockResolvedValue(null);
  const started = proof.chunk('guide', 1, 'active', 0, read);
  expect(proof.chunk('guide', 1, 'active', 0, read)).toBe(started);
  await Promise.all([
    started,
    proof.chunk('other', 1, 'active', 0, read),
    proof.chunk('guide', 2, 'active', 0, read),
    proof.chunk('guide', 1, 'previous', 0, read),
    proof.chunk('guide', 1, 'active', 1, read),
  ]);
  expect(read).toHaveBeenCalledTimes(5);
});

it('shares a failing read only within its own review', async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(Error('unavailable'))
    .mockResolvedValue(['active']);
  const first = new DiscoveryRouteProofReads([]);
  const failed = first.ragHead('guide', 1, read);
  expect(first.ragHead('guide', 1, read)).toBe(failed);
  await expect(failed).rejects.toThrow('unavailable');
  const second = new DiscoveryRouteProofReads([]);
  await expect(second.ragHead('guide', 1, read)).resolves.toEqual(['active']);
  expect(read).toHaveBeenCalledTimes(2);
});

it('coalesces the traversal KG snapshot but never carries it into another review', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(['first'])
    .mockResolvedValueOnce(['next']);
  const proof = new DiscoveryRouteProofReads([]);
  const pending = proof.kgGenerations(read);
  expect(proof.kgGenerations(read)).toBe(pending);
  await expect(pending).resolves.toEqual(['first']);
  await expect(
    new DiscoveryRouteProofReads(proof.scope).kgGenerations(read),
  ).resolves.toEqual(['next']);
  expect(read).toHaveBeenCalledTimes(2);
});
