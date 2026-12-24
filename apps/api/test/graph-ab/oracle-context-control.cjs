const assert = require('node:assert/strict');

async function restoreMissingHop(
  question,
  baseline,
  proved,
  user,
  context,
  directed,
) {
  assert.ok(proved.length > 1, 'Expected a verified multi-hop path');
  const lastHop = proved.at(-1);
  assert.ok(
    proved.slice(0, -1).every((hop) => hop.documentId !== lastHop.documentId),
  );
  const items = baseline.items.filter(
    (item) => item.chunkId !== lastHop.chunkId,
  );
  assert.ok(
    items.length < baseline.items.length,
    'Expected the final hop in the baseline',
  );
  const masked = context.supplement(question, { ...baseline, items }, []);
  const restored = await directed.supplement(question, masked, user);
  return { removed: lastHop.chunkId, masked, restored };
}

module.exports = { restoreMissingHop };
