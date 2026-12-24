const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const manifest = require('../../../../benchmarks/graph-oracle-v1/corpus.json');
const { loadHoldout } = require('./holdout.cjs');
const {
  seedOracle,
  validateOracle,
  verifyOraclePath,
} = require('./oracle-routes.cjs');

const root = path.resolve(__dirname, '../../../..');
const load = (fixture) =>
  loadHoldout(fixture, root, undefined, [
    'identity',
    'ordinary',
    'negative',
    'access',
  ]);

test('oracle uses frozen exact source lines and rejects edited routes or ranges', async () => {
  const fixture = await load(manifest);
  validateOracle(fixture);
  assert.equal(Object.keys(fixture.documents).length, 8);
  assert.ok(
    fixture.documents['graph-pipeline'].startsWith('## 知识图谱管线\n'),
  );
  const edits = structuredClone(fixture);
  edits.routes['broker-kg'].quote += 'Edited.';
  assert.throws(() => validateOracle(edits), /graph-pipeline/u);
  const invalidRange = structuredClone(manifest);
  invalidRange.documents.workflow.lines = [0, 1];
  await assert.rejects(load(invalidRange), /m6-fixed-workflow/u);
});

test('the path check rejects reversed, missing, extra and wrong-source hops', () => {
  const item = manifest.cases[0];
  const titles = { broker: 'graph-pipeline', storage: 'publish-architecture' };
  const proved = [
    { documentId: 'broker', directedRouteQuotes: [item.proof[0][1]] },
    { documentId: 'storage', directedRouteQuotes: [item.proof[1][1]] },
  ];
  verifyOraclePath(manifest, item.route, proved, titles);
  for (const paths of [
    proved.toReversed(),
    [proved[0]],
    [...proved, proved[1]],
  ])
    assert.throws(() => verifyOraclePath(manifest, item.route, paths, titles));
  assert.throws(() =>
    verifyOraclePath(manifest, item.route, proved, {
      broker: 'other',
      storage: titles.storage,
    }),
  );
});

function oracleStore({
  kg = true,
  count = 1,
  existing = 0,
  content = 'Exact original.\nNext line.',
} = {}) {
  const observed = { writes: [], closed: false, committed: false };
  const records = (value) => ({
    records: [{ get: () => ({ toNumber: () => value }) }],
  });
  const env = {
    project: 'knowbase-acceptance-1234abcd',
    source: {
      query: async () => [
        { documentId: 'document', pipeline: 'rag', generation: 'current-text' },
        ...(kg
          ? [
              {
                documentId: 'document',
                pipeline: 'kg',
                generation: 'current-graph',
              },
            ]
          : []),
      ],
    },
    elastic: {
      search: async (query) => {
        assert.equal(query.query.term.generation_id, 'current-text');
        return {
          hits: {
            total: { value: 1 },
            hits: [{ _source: { chunk_index: 2, content } }],
          },
        };
      },
    },
    graph: {
      session: () => ({
        close: async () => {
          observed.closed = true;
        },
        executeWrite: async (operation) => {
          const result = await operation({
            run: async (_query, parameters) => {
              if (!parameters) return records(existing);
              observed.writes.push(...parameters.routes);
              return records(count);
            },
          });
          observed.committed = true;
          return result;
        },
      }),
    },
  };
  return { env, observed };
}

const titles = { document: 'operations' };
const fixture = {
  routes: {
    handoff: {
      from: 'broker',
      to: 'worker',
      kind: 'forwards-to',
      document: 'operations',
      quote: 'Exact original.',
    },
  },
};

test('oracle binds the original line to matching active text and graph chunks', async () => {
  const { env, observed } = oracleStore();
  assert.equal(await seedOracle(env, titles, fixture), 1);
  assert.equal(observed.writes[0].chunkId, 'document:v1:c2:current-graph');
  assert.equal(observed.writes[0].content, 'Exact original.\nNext line.');
  assert.equal(observed.committed, true);
  assert.equal(observed.closed, true);
});

test('oracle refuses shared environments and stamps no writes without an active exact source', async () => {
  const missing = oracleStore({ kg: false });
  await assert.rejects(
    seedOracle(missing.env, titles, fixture),
    /document: kg/u,
  );
  assert.equal(missing.observed.writes.length, 0);
  const substring = oracleStore({ content: 'Not the Exact original.' });
  await assert.rejects(
    seedOracle(substring.env, titles, fixture),
    /missing exact RAG source line/u,
  );
  assert.equal(substring.observed.writes.length, 0);
  const shared = oracleStore();
  shared.env.project = 'knowbase';
  await assert.rejects(seedOracle(shared.env, titles, fixture));
  assert.equal(shared.observed.writes.length, 0);
});

test('oracle rejects a populated route graph and rolls back a partial write', async () => {
  const populated = oracleStore({ existing: 2 });
  await assert.rejects(seedOracle(populated.env, titles, fixture));
  assert.equal(populated.observed.writes.length, 0);
  assert.equal(populated.observed.closed, true);
  const mismatch = oracleStore({ count: 0 });
  await assert.rejects(
    seedOracle(mismatch.env, titles, fixture),
    /rolling back/u,
  );
  assert.equal(mismatch.observed.committed, false);
  assert.equal(mismatch.observed.closed, true);
});
