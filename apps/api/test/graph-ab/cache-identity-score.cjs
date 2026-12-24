const assert = require('node:assert/strict');

function scoreCacheIdentity(titles, observations, manifests) {
  const keys = new Set();
  const rows = Object.entries(titles).map(([documentId, title]) => {
    const events = observations.filter(
      (event) => event.documentId === documentId,
    );
    assert.ok(
      events.length &&
        events.every(
          (event) =>
            event.version === 1 && ['hit', 'miss'].includes(event.result),
        ),
      title,
    );
    assert.deepEqual(
      [...new Set(events.map((event) => event.pipeline))].sort(),
      ['kg', 'rag'],
      title,
    );
    const distinct = new Set(events.map((event) => event.key));
    assert.equal(
      distinct.size,
      1,
      `${title}: pipelines did not use the same key`,
    );
    const [key] = distinct;
    assert.match(key, /^[0-9a-f]{64}$/u, title);
    assert.ok(!keys.has(key), `${title}: different documents shared a key`);
    keys.add(key);
    const matched = manifests.filter(
      (manifest) => manifest.documentId === documentId && manifest.key === key,
    );
    assert.equal(
      matched.length,
      1,
      `${title}: no persisted manifest for observed key`,
    );
    assert.ok(
      Number.isSafeInteger(matched[0].count) && matched[0].count > 0,
      title,
    );
    return {
      title,
      chunks: matched[0].count,
      cacheReads: Object.fromEntries(
        ['rag', 'kg'].map((pipeline) => [
          pipeline,
          events
            .filter((event) => event.pipeline === pipeline)
            .map((event) => event.result),
        ]),
      ),
    };
  });
  return {
    collection: 'ingestion_chunks',
    documentsWithSharedKey: rows.length,
    distinctDocumentKeys: keys.size,
    rows,
  };
}

module.exports = { scoreCacheIdentity };
