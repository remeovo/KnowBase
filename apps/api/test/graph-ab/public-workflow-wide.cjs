const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { covered } = require('./evidence.cjs');
const { verifyWithheld } = require('./holdout.cjs');

async function collectWidePass(env, fixture, titles, actors, rows, save) {
  const topK = fixture.topK * 2;
  const forbidden = new Set(
    Object.keys(titles).filter((id) => fixture.restricted.includes(titles[id])),
  );
  for (const item of fixture.cases) {
    const { baseline, paths } = await env.probe(
      'acceptance-reader',
      item.question,
      topK,
    );
    assert.ok(
      baseline.items.every((source) => !forbidden.has(source.documentId)),
      item.id,
    );
    assert.ok(
      paths
        .flatMap((entry) => entry.relations)
        .every((edge) => !forbidden.has(edge.documentId)),
      item.id,
    );
    const result = {
      id: item.id,
      coverage: covered(item.proof, baseline.items, titles),
    };
    if (item.withheldProof) {
      const control = await env.probe(
        'acceptance-outsider',
        item.question,
        topK,
      );
      result.access = await verifyWithheld(
        item,
        control,
        titles,
        actors.reader,
        actors.outsider,
      );
    }
    rows.push(result);
    await save();
  }
}

function summarizeWideWindow(cases, baselinePasses, widePasses, stableGaps) {
  const ids = cases.map(({ id }) => id);
  assert.equal(baselinePasses.length, 2);
  assert.equal(widePasses.length, 2);
  for (const rows of [...baselinePasses, ...widePasses])
    assert.deepEqual(
      rows.map(({ id }) => id),
      ids,
    );
  const result = {
    restoredBoth: [],
    unresolvedBoth: [],
    unstable: [],
    regressions: [],
    accessVerified: [],
  };
  for (const [index, item] of cases.entries()) {
    const wide = widePasses.map((rows) => rows[index]);
    for (const row of wide)
      assert.ok(
        row.coverage.length === item.proof.length &&
          row.coverage.every((value) => typeof value === 'boolean'),
        item.id,
      );
    if (item.withheldProof) {
      assert.ok(
        wide.every((row) => row.access?.forbiddenSources > 0),
        item.id,
      );
      result.accessVerified.push(item.id);
      continue;
    }
    if (
      baselinePasses.some((rows, pass) =>
        rows[index].baselineCoverage.some(
          (hit, position) => hit && !wide[pass].coverage[position],
        ),
      )
    )
      result.regressions.push(item.id);
    if (!isDeepStrictEqual(wide[0].coverage, wide[1].coverage))
      result.unstable.push(item.id);
    else if (stableGaps.includes(item.id))
      result[
        wide[0].coverage.every(Boolean) ? 'restoredBoth' : 'unresolvedBoth'
      ].push(item.id);
  }
  return result;
}

module.exports = { collectWidePass, summarizeWideWindow };
