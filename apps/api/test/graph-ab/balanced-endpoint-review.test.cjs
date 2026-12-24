const assert = require('node:assert/strict');
const { test } = require('node:test');
const { reviewBalancedEndpoint } = require('./balanced-endpoint-review.cjs');

const item = { id: 'case', group: 'identity' };
const original = {
  documentId: 'start',
  chunkIndex: 1,
  sourceReference: {},
  content: 'Original.',
};
const replacement = {
  documentId: 'end',
  chunkIndex: 2,
  sourceReference: {},
  content: 'Replacement.',
};
const row = {
  baseline: { items: [original], promptBytes: 100 },
  candidate: { items: [replacement], promptBytes: 110 },
  textRequests: 1,
  textFailure: false,
  extraMs: 12.3,
};

test('records exact evidence windows separately with cost and slot accounting', async () => {
  const captured = [];
  const summary = await reviewBalancedEndpoint(
    item,
    row,
    [replacement],
    [original],
    { start: 'first', end: 'second' },
    async (id, windows) => captured.push({ id, ...windows }),
  );
  assert.deepEqual(summary, {
    requests: 1,
    failed: false,
    items: 1,
    replaced: 1,
    baselinePromptBytes: 100,
    candidatePromptBytes: 110,
    extraMs: 12,
  });
  assert.deepEqual(captured, [
    {
      id: 'case',
      baseline: [{ title: 'first', chunkIndex: 1, content: 'Original.' }],
      candidate: [{ title: 'second', chunkIndex: 2, content: 'Replacement.' }],
    },
  ]);
});

test('rejects added slots or a failed control that changes the evidence', async () => {
  const capture = () => assert.fail('Unverified windows were captured');
  await assert.rejects(
    reviewBalancedEndpoint(
      item,
      {
        ...row,
        candidate: { items: [original, replacement] },
      },
      [replacement],
      [],
      {},
      capture,
    ),
  );
  await assert.rejects(
    reviewBalancedEndpoint(
      item,
      {
        ...row,
        textFailure: true,
      },
      [replacement],
      [original],
      {},
      capture,
    ),
  );
});
