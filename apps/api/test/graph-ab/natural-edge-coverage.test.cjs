const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const manifest = require('../../../../benchmarks/graph-natural-holdout-v1/corpus.json');
const previous = require('../../../../benchmarks/graph-oracle-v2/corpus.json');
const { scoreNaturalEdges } = require('./natural-edge-coverage.cjs');
const { loadHoldout } = require('./holdout.cjs');
const { validateOracle } = require('./oracle-routes.cjs');

test('the frozen holdout uses source passages disjoint from rule development', async () => {
  const fixture = await loadHoldout(
    manifest,
    path.resolve(__dirname, '../../../..'),
    undefined,
    ['identity', 'ordinary', 'negative', 'access'],
  );
  validateOracle(fixture, ['stored-in', 'reused-by'], true);
  assert.equal(fixture.cases.filter((item) => item.route.length > 1).length, 2);
  for (const source of Object.values(manifest.documents)) {
    for (const older of Object.values(previous.documents).filter(
      (doc) => doc.path === source.path,
    ))
      assert.ok(
        source.lines[1] < older.lines[0] || older.lines[1] < source.lines[0],
      );
  }
});

test('edge coverage requires direction and exact source, not just an entity pair', () => {
  const edge = {
    from: 'markdown',
    to: 'mongodb',
    kind: 'stored-in',
    document: 'guide',
    quote: 'Original.',
  };
  const otherSource = { ...edge, document: 'guide-copy' };
  const reversed = { ...edge, from: edge.to, to: edge.from };
  assert.deepEqual(
    scoreNaturalEdges({ expected: edge }, [edge, edge, otherSource, reversed]),
    {
      expected: 1,
      extracted: 3,
      matched: 1,
      missing: [],
      unlisted: [otherSource, reversed],
    },
  );
  assert.deepEqual(scoreNaturalEdges({ expected: edge }, []), {
    expected: 1,
    extracted: 0,
    matched: 0,
    missing: ['expected'],
    unlisted: [],
  });
});
