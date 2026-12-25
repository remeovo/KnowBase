const assert = require('node:assert/strict');
const { test } = require('node:test');
const { restoreMissingHop } = require('./oracle-context-control.cjs');

test('the separate counterfactual hides only the last hop and uses the real supplement contract', async () => {
  const first = { documentId: 'one', chunkId: 'first' };
  const last = { documentId: 'two', chunkId: 'last' };
  const other = { documentId: 'three', chunkId: 'other' };
  const unchanged = { items: [first, last, other], prompt: 'original' };
  const user = { id: 'reader' };
  const context = {
    supplement: (_question, masked, candidates) => {
      assert.deepEqual(candidates, []);
      return { ...masked, prompt: 'rebuilt' };
    },
  };
  const directed = {
    supplement: async (question, masked, actor) => {
      assert.equal(question, 'route');
      assert.equal(actor, user);
      assert.deepEqual(masked, { items: [first, other], prompt: 'rebuilt' });
      return { ...masked, items: [...masked.items, last] };
    },
  };
  const result = await restoreMissingHop(
    'route',
    unchanged,
    [first, last],
    user,
    context,
    directed,
  );
  assert.equal(result.removed, last.chunkId);
  assert.deepEqual(result.restored.items, [first, other, last]);
  assert.deepEqual(unchanged.items, [first, last, other]);
  await assert.rejects(
    restoreMissingHop('route', unchanged, [first], user, context, directed),
    /Expected a verified multi-hop path/u,
  );
});
