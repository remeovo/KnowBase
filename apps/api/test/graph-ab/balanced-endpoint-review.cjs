const assert = require('node:assert/strict');

async function reviewBalancedEndpoint(
  item,
  row,
  added,
  removed,
  titles,
  capture,
) {
  const { baseline, candidate, textRequests, textFailure, extraMs } = row;
  const relation = ['identity', 'temporal'].includes(item.group);
  assert.equal(baseline.items.length, candidate.items.length, item.id);
  assert.ok(added.length <= 2 && removed.length === added.length, item.id);
  assert.ok(
    removed.every(
      (source) => source.sourceReference && !source.sources?.includes('graph'),
    ),
    item.id,
  );
  assert.ok(
    Number.isInteger(textRequests) &&
      textRequests >= added.length &&
      textRequests <= 2,
    item.id,
  );
  assert.equal(typeof textFailure, 'boolean', item.id);
  if (textFailure || !relation)
    assert.deepEqual(baseline.items, candidate.items, item.id);
  if (!relation) assert.equal(textRequests, 0, item.id);
  if (relation) {
    const evidence = (items) =>
      items
        .filter((source) => source.sourceReference)
        .map((source) => ({
          title: titles[source.documentId],
          chunkIndex: source.chunkIndex,
          content: source.content,
        }));
    await capture(item.id, {
      baseline: evidence(baseline.items),
      candidate: evidence(candidate.items),
    });
  }
  return {
    requests: textRequests,
    failed: textFailure,
    items: baseline.items.length,
    replaced: removed.length,
    baselinePromptBytes: baseline.promptBytes,
    candidatePromptBytes: candidate.promptBytes,
    extraMs: Math.round(extraMs),
  };
}

module.exports = { reviewBalancedEndpoint };
