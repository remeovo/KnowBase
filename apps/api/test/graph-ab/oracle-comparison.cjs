const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { covered } = require('./evidence.cjs');

async function readNaturalRoutes(env, fixture, titles, forbidden) {
  const rows = {};
  for (const item of fixture.cases) {
    const { baseline, candidate, proved, routeReadFailure } = await env.probe(
      'acceptance-reader',
      item.question,
      fixture.topK,
    );
    for (const source of [...baseline.items, ...candidate.items, ...proved])
      assert.ok(!forbidden.has(source.documentId), item.id);
    rows[item.id] = {
      baselineCoverage: covered(item.proof, baseline.items, titles),
      naturalCoverage: covered(item.proof, candidate.items, titles),
      proved: proved.length,
      added: candidate.items.length - baseline.items.length,
      ...(routeReadFailure && { routeReadFailure }),
    };
  }
  return rows;
}

function summarizeNaturalGaps(rows) {
  const stable = rows.every((row) =>
    isDeepStrictEqual(row.baselineCoverage, row.natural.baselineCoverage),
  );
  const gaps = rows.filter(
    (row) =>
      row.hops > 1 &&
      row.indexedCoverage.every(Boolean) &&
      !row.natural.baselineCoverage.every(Boolean) &&
      !row.baselineCoverage.every(Boolean),
  );
  const recovered = (key) =>
    gaps.filter((row) => key(row).every(Boolean)).map((row) => row.id);
  return {
    stableBaselineCoverage: stable,
    multiHopGaps: gaps.map((row) => row.id),
    naturalRecovered: recovered((row) => row.natural.naturalCoverage),
    oracleRecovered: recovered((row) => row.candidateCoverage),
  };
}

module.exports = { readNaturalRoutes, summarizeNaturalGaps };
