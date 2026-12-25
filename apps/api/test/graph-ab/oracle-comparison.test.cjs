const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const manifest = require('../../../../benchmarks/graph-oracle-v2/corpus.json');
const firstRound = require('../../../../benchmarks/graph-oracle-v1/corpus.json');
const previousHoldout = require('../../../../benchmarks/graph-holdout-v1/corpus.json');
const { loadHoldout } = require('./holdout.cjs');
const { validateOracle } = require('./oracle-routes.cjs');
const {
  readNaturalRoutes,
  summarizeNaturalGaps,
} = require('./oracle-comparison.cjs');

test('comparison corpus freezes new original sources and coherent route annotations', async () => {
  const fixture = await loadHoldout(
    manifest,
    path.resolve(__dirname, '../../../..'),
    undefined,
    ['identity', 'ordinary', 'negative', 'access'],
  );
  validateOracle(fixture);
  const earlier = new Set(
    [firstRound, previousHoldout].flatMap((study) =>
      Object.values(study.documents).map((doc) => doc.path),
    ),
  );
  assert.ok(Object.values(fixture.documents).length >= 8);
  assert.ok(
    Object.values(manifest.documents).every((doc) => !earlier.has(doc.path)),
  );
  for (const item of fixture.cases.filter((entry) => entry.route.length))
    assert.equal(
      new Set(item.proof.map(([title]) => title)).size,
      item.route.length,
    );
});

test('the natural arm uses only frozen questions and rejects a forbidden source', async () => {
  const fixture = {
    topK: 5,
    cases: [{ id: 'private', question: 'Route?', proof: [] }],
  };
  const env = {
    probe: async (...args) => {
      assert.deepEqual(args, ['acceptance-reader', 'Route?', 5]);
      return {
        baseline: { items: [] },
        candidate: { items: [] },
        proved: [{ documentId: 'restricted' }],
      };
    },
  };
  await assert.rejects(
    readNaturalRoutes(env, fixture, {}, new Set(['restricted'])),
    /private/u,
  );
  assert.deepEqual(await readNaturalRoutes(env, fixture, {}, new Set()), {
    private: { baselineCoverage: [], naturalCoverage: [], proved: 1, added: 0 },
  });
});

test('a graph timeout is retained separately from an empty graph result', async () => {
  const fixture = {
    topK: 5,
    cases: [{ id: 'timeout', question: 'Route?', proof: [] }],
  };
  const baseline = { items: [] };
  const env = {
    probe: async () => ({
      baseline,
      candidate: baseline,
      proved: [],
      routeReadFailure: 'timeout',
    }),
  };
  const rows = await readNaturalRoutes(env, fixture, {}, new Set());
  assert.equal(rows.timeout.routeReadFailure, 'timeout');
  assert.equal(rows.timeout.added, 0);
});

test('only indexed evidence missed by both baseline reads counts as a natural multi-hop gap', () => {
  const base = {
    id: 'recoverable',
    hops: 2,
    indexedCoverage: [true, true],
    baselineCoverage: [true, false],
    candidateCoverage: [true, true],
    natural: {
      baselineCoverage: [true, false],
      naturalCoverage: [true, false],
    },
  };
  assert.deepEqual(
    summarizeNaturalGaps([
      base,
      { ...base, id: 'absent-index', indexedCoverage: [true, false] },
      { ...base, id: 'single-hop', hops: 1 },
      { ...base, id: 'unstable', baselineCoverage: [true, true] },
      {
        ...base,
        id: 'already-covered',
        baselineCoverage: [true, true],
        natural: { baselineCoverage: [true, true] },
      },
    ]),
    {
      stableBaselineCoverage: false,
      multiHopGaps: ['recoverable'],
      naturalRecovered: [],
      oracleRecovered: ['recoverable'],
    },
  );
  assert.deepEqual(
    summarizeNaturalGaps([
      {
        ...base,
        natural: { ...base.natural, naturalCoverage: [true, true] },
        candidateCoverage: [true, false],
      },
    ]),
    {
      stableBaselineCoverage: true,
      multiHopGaps: ['recoverable'],
      naturalRecovered: ['recoverable'],
      oracleRecovered: [],
    },
  );
});
