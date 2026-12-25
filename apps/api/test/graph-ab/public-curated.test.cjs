const assert = require('node:assert/strict');
const { test } = require('node:test');
const parent = require('../../../../benchmarks/graph-public-independent-v1/corpus.json');
const overlay = require('../../../../benchmarks/graph-public-curated-v1/overlay.json');
const { digest } = require('./public-independent-fixture.cjs');
const { loadCurated } = require('./public-curated-fixture.cjs');
const {
  withChangedHead,
  withPrivatePolicy,
} = require('./public-curated-lifecycle.cjs');
const { curatedWindow } = require('./public-curated-window.cjs');

const slot = (id) => ({
  documentId: id,
  content: `Source ${id}`,
  chunkId: id,
  sourceReference: {
    version: 1,
    contentId: `content-${id}`,
    generation: 'current',
    chunkIndex: 1,
  },
  sources: ['keyword'],
});
const hop = (item, quote) => ({
  ...item,
  directedRouteQuotes: [quote],
  sourceIndexRevisions: [
    {
      documentId: item.documentId,
      pipeline: 'kg',
      generation: 'kg-old',
      version: 1,
    },
  ],
});

test('same-budget curated windows keep the whole proof and never evict a present hop or the graph summary', () => {
  const first = slot('first');
  const second = slot('second');
  const third = slot('third');
  const spare = slot('spare');
  const tail = slot('tail');
  const summary = { ...slot('summary'), sources: ['graph'] };
  const found = hop(slot('new'), 'last hop');
  const original = [first, second, third, spare, tail, summary];
  const selected = curatedWindow(
    original,
    [hop(tail, 'leading hop'), found, hop(found, 'last alias')],
    () => true,
  );
  assert.equal(selected.length, original.length);
  assert.deepEqual(
    selected.map(({ chunkId }) => chunkId),
    ['first', 'second', 'third', 'tail', 'summary', 'new'],
  );
  assert.deepEqual(selected[3].directedRouteQuotes, ['leading hop']);
  assert.deepEqual(selected[5].directedRouteQuotes, ['last hop', 'last alias']);
  assert.equal(tail.directedRouteQuotes, undefined);
});

test('rejects over-budget, stale and partial curated replacements atomically', () => {
  const first = slot('first');
  const original = [first, slot('tail')];
  const found = hop(slot('new'), 'last hop');
  const old = {
    ...first,
    sourceReference: { ...first.sourceReference, version: 2 },
  };
  assert.equal(
    curatedWindow(original, [hop(old, 'old first'), found], () => true),
    original,
  );
  assert.equal(
    curatedWindow(original, [hop(first, 'first'), found], () => false),
    original,
  );
  assert.equal(
    curatedWindow(original, [found, hop(slot('too-many'), 'more')], () => true),
    original,
  );
  assert.equal(
    curatedWindow(original, [found, slot('no-proof')], () => true),
    original,
  );
  assert.equal(
    curatedWindow(original, [], () => true),
    original,
  );
});

test('refuses edited parent bytes before fetching any sources', async () => {
  await assert.rejects(
    loadCurated(
      Buffer.from(JSON.stringify(parent)),
      overlay,
      assert.fail,
      assert.fail,
    ),
    /parent changed/u,
  );
});

test('rejects a changed or unverified upstream document before staging routes', async () => {
  const parentBytes = Buffer.from(JSON.stringify(parent));
  const pinned = { ...overlay, parentSha256: digest(parentBytes) };
  await assert.rejects(
    loadCurated(parentBytes, pinned, assert.fail, async () =>
      Buffer.from('edited'),
    ),
    /docs\//u,
  );
});

test('restores the active index head on a later probe failure and disallows a shared stack', async () => {
  const changes = [];
  const source = hop(slot('source'), 'proof');
  const env = {
    project: 'knowbase-acceptance-0123abcd',
    source: {
      query: async (_sql, args) => {
        changes.push(args);
        return [[{ generation: args[0] }], 1];
      },
    },
  };
  await assert.rejects(
    withChangedHead(env, source, 'kg', () => {
      throw Error('probe failed');
    }),
    /probe failed/u,
  );
  assert.equal(changes.length, 2);
  assert.equal(changes[0][4], 'kg-old');
  assert.equal(changes[1][0], 'kg-old');
  assert.equal(changes[1][4], changes[0][0]);
  await assert.rejects(
    withChangedHead({ ...env, project: 'knowbase' }, source, 'kg', assert.fail),
  );
  assert.equal(changes.length, 2);
});

test('restores only the original ACL on probe failure without changing the document revision', async () => {
  const transitions = [];
  const source = slot('published');
  const env = {
    project: 'knowbase-acceptance-0123abcd',
    source: {
      query: async (_sql, args) => {
        transitions.push(args);
        return [[{ id: source.documentId }], 1];
      },
    },
  };
  await assert.rejects(
    withPrivatePolicy(env, source, () => {
      throw Error('read interrupted');
    }),
    /read interrupted/u,
  );
  assert.deepEqual(transitions, [
    ['PRIVATE', source.documentId, 1, 'TEAM'],
    ['TEAM', source.documentId, 1, 'PRIVATE'],
  ]);
});
