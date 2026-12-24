const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  createReviewRegister,
  evidenceReader,
  scopes,
  selectScope,
} = require('./public-curated-scope.cjs');
const { loadReviewedHoldout } = require('./public-reviewed-holdout.cjs');
const holdout = require('../../../../benchmarks/graph-public-reviewed-holdout-v1/corpus.json');
const fs = require('node:fs');

const documentId = '11111111-aaaa-4444-8888-111111111111';
const generation = '22222222-bbbb-4444-8888-222222222222';
const ref = (kind, index) => ({
  documentId,
  generation,
  version: 1,
  quote: `Reviewed evidence ${index}.`,
  kind,
  chunkId: `${documentId}:v1:c${index}:${generation}`,
});
const entries = () =>
  Object.entries(scopes).map(([profile, { kinds }], offset) => ({
    profile,
    hops: kinds.map((kind, index) => ref(kind, 10 * offset + index)),
    supports: [ref(undefined, 10 * offset + kinds.length)],
  }));

test('requires both an explicit endpoint pair and a matching operational intent', () => {
  const deployment = () => ['deployment', 'pod'];
  const ingress = () => ['ingress', 'pod'];
  assert.equal(
    selectScope('滚动更新里谁是所有者？', deployment),
    'rollout-ownership',
  );
  assert.equal(
    selectScope('selector 找到的后端如何转发流量？', ingress),
    'ingress-backend-discovery',
  );
  assert.equal(selectScope('滚动更新步骤是什么？', deployment), null);
  assert.equal(
    selectScope('滚动更新后是谁拥有 Pod？ readiness 失败怎么办？', deployment),
    null,
  );
  assert.equal(selectScope('转发流量前如何用 DNS 解析服务名？', ingress), null);
  assert.equal(
    selectScope('滚动更新里谁是所有者？', () => ['pod', 'deployment']),
    null,
  );
  assert.equal(
    selectScope('滚动更新里谁是所有者？', () => null),
    null,
  );
});

test('does not explore Neo4j when an applicable reviewed workflow is not resolved', async () => {
  const read = evidenceReader(assert.fail, () => null, assert.fail);
  assert.deepEqual(await read('deployment', 'pod', []), []);
});

test('checks the full ordered live path, then returns every reviewed source for normal readback', async () => {
  const registered = entries();
  const [first] = registered;
  const catalog = createReviewRegister(registered);
  const live = first.hops.map(({ kind, ...reference }) => reference);
  let path = [live];
  const scope = [{ documentId, version: 1 }];
  const signal = new AbortController().signal;
  const read = evidenceReader(
    async (from, to, visible, options) => {
      assert.deepEqual([from, to], ['deployment', 'pod']);
      assert.equal(visible, scope);
      assert.equal(options.signal, signal);
      assert.deepEqual(options.kinds, scopes[first.profile].kinds);
      return path;
    },
    () => first.profile,
    () => catalog,
  );
  assert.deepEqual(await read('deployment', 'pod', scope, { signal }), [
    [...live, ...first.supports],
  ]);
  for (const unstable of [
    [live, live],
    [live.slice(0, 1)],
    [live.toReversed()],
    [[{ ...live[0], version: 2 }, live[1]]],
  ]) {
    path = unstable;
    assert.deepEqual(await read('deployment', 'pod', scope, { signal }), []);
  }
});

test('fails closed on duplicate and malformed source bindings', () => {
  const duplicate = entries();
  duplicate[0].supports.push(duplicate[0].hops[0]);
  assert.throws(() => createReviewRegister(duplicate));
  const unbound = entries();
  unbound[0].supports[0].chunkId = 'unbound';
  assert.throws(() => createReviewRegister(unbound));
  const wrongRole = entries();
  wrongRole[0].hops.reverse();
  assert.throws(() => createReviewRegister(wrongRole));
});

test('source holdout rejects policy edits and unverified upstream bytes', async () => {
  await assert.rejects(
    loadReviewedHoldout(holdout, Buffer.from('edited-evaluator'), assert.fail),
    /policy changed/u,
  );
  await assert.rejects(
    loadReviewedHoldout(
      holdout,
      fs.readFileSync(require.resolve('./public-curated-scope.cjs')),
      async () => Buffer.from('edited source'),
    ),
    /\.go|\.adoc/u,
  );
});
