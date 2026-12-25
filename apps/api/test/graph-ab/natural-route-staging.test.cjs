const assert = require('node:assert/strict');
const { test } = require('node:test');
const { routesFromChunks } = require('./natural-route-staging.cjs');

const head = { documentId: 'doc', kg: 'graph', rag: 'text' };
const fact = {
  from: 'markdown',
  to: 'mongodb',
  kind: 'stored-in',
  quote: 'Verbatim.',
};
const hit = (overrides = {}) => ({
  _source: {
    document_id: 'doc',
    document_version: 1,
    generation_id: 'text',
    chunk_index: 2,
    content: fact.quote,
    ...overrides,
  },
});

test('candidates bind the exact source and deduplicate repeated text within one document', () => {
  let reads = 0;
  const result = routesFromChunks(
    head,
    [hit(), hit({ chunk_index: 3 })],
    (content) => {
      assert.equal(content, fact.quote);
      reads++;
      return [fact];
    },
  );
  assert.equal(reads, 2);
  assert.deepEqual(result, [
    {
      ...fact,
      documentId: 'doc',
      generation: 'graph',
      chunkId: 'doc:v1:c2:graph',
      content: fact.quote,
    },
  ]);
});

test('stale or foreign chunks and invented quotations cannot be staged', () => {
  for (const badChunk of [
    hit({ document_version: 2 }),
    hit({ document_id: 'other' }),
    hit({ generation_id: 'stale' }),
  ])
    assert.throws(() =>
      routesFromChunks(head, [badChunk], () =>
        assert.fail('unverified chunk reached extraction'),
      ),
    );
  assert.throws(() =>
    routesFromChunks(head, [hit({ content: 'Not the original.' })], () => [
      fact,
    ]),
  );
});
