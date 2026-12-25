const assert = require('node:assert/strict');
const { test } = require('node:test');
const { observeCacheIdentity } = require('./cache-identity-probe.cjs');
const { scoreCacheIdentity } = require('./cache-identity-score.cjs');

test('the private probe preserves interleaved pipeline identity and original read outcomes', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const cached = ['chunk'];
  const failure = Error('cache read failed');
  const artifacts = {
    find: async (key) => {
      if (key === 'rag-key') await gate;
      if (key === 'failure') throw failure;
      return key === 'rag-key' ? cached : undefined;
    },
  };
  const rag = { rebuildDocument: async () => artifacts.find('rag-key') };
  const kg = {
    rebuildDocument: async (_id, version) =>
      artifacts.find(version === 1 ? 'kg-key' : 'failure'),
  };
  const snapshot = observeCacheIdentity(artifacts, rag, kg);
  const delayed = rag.rebuildDocument('rag-doc', 1);
  assert.equal(await kg.rebuildDocument('kg-doc', 1), undefined);
  await assert.rejects(
    kg.rebuildDocument('kg-doc', 2),
    (error) => error === failure,
  );
  await artifacts.find('outside-pipeline');
  release();
  assert.equal(await delayed, cached);
  assert.deepEqual(snapshot(), [
    {
      documentId: 'kg-doc',
      pipeline: 'kg',
      version: 1,
      key: 'kg-key',
      result: 'miss',
    },
    {
      documentId: 'kg-doc',
      pipeline: 'kg',
      version: 2,
      key: 'failure',
      result: 'failed',
    },
    {
      documentId: 'rag-doc',
      pipeline: 'rag',
      version: 1,
      key: 'rag-key',
      result: 'hit',
    },
  ]);
});

const [firstKey, secondKey] = ['a'.repeat(64), 'b'.repeat(64)];
const titles = { first: 'one', second: 'two' };
const reads = Object.entries({ first: firstKey, second: secondKey }).flatMap(
  ([documentId, key]) => [
    { documentId, key, pipeline: 'rag', version: 1, result: 'miss' },
    { documentId, key, pipeline: 'kg', version: 1, result: 'hit' },
  ],
);
const manifests = [
  { documentId: 'first', key: firstKey, count: 3 },
  { documentId: 'second', key: secondKey, count: 3 },
];

test('requires two consumers and a matching stored manifest without returning keys', () => {
  const summary = scoreCacheIdentity(titles, reads, manifests);
  assert.equal(summary.distinctDocumentKeys, 2);
  assert.equal(summary.documentsWithSharedKey, 2);
  assert.equal(summary.rows[0].chunks, 3);
  assert.deepEqual(summary.rows[0].cacheReads, { rag: ['miss'], kg: ['hit'] });
  assert.ok(!JSON.stringify(summary).includes(firstKey));
  assert.throws(() => scoreCacheIdentity(titles, reads.slice(1), manifests));
  assert.throws(
    () => scoreCacheIdentity(titles, reads, manifests.slice(1)),
    /persisted manifest/u,
  );
});

test('rejects divergence, cross-document key collisions, failed reads, and stale versions', () => {
  const mismatched = reads.map((event, index) =>
    index === 0 ? { ...event, key: secondKey } : event,
  );
  assert.throws(
    () => scoreCacheIdentity(titles, mismatched, manifests),
    /same key/u,
  );
  assert.throws(
    () =>
      scoreCacheIdentity(
        titles,
        reads.map((event) => ({ ...event, key: firstKey })),
        manifests,
      ),
    /different documents/u,
  );
  for (const patch of [{ version: 2 }, { result: 'failed' }])
    assert.throws(() =>
      scoreCacheIdentity(
        titles,
        [{ ...reads[0], ...patch }, ...reads.slice(1)],
        manifests,
      ),
    );
});
