const assert = require('node:assert/strict');
const { covered } = require('./evidence.cjs');
const { verifyWithheld } = require('./holdout.cjs');
const { linkedCandidates } = require('./public-link-candidates.cjs');
const { graphEvidence } = require('./public-natural-candidates.cjs');
const { replaceEvidence } = require('./public-evidence-replay.cjs');

function selectArms(
  question,
  before,
  { pages, facts, markdownBlocks, routeEndpoints, fits },
) {
  const endpoints = routeEndpoints(question);
  const link = endpoints
    ? linkedCandidates(
        question,
        before.filter((source) => source.sourceReference),
        pages,
        markdownBlocks,
      )
    : [];
  const route = graphEvidence(question, endpoints, facts);
  assert.ok(route.every((fact) => fact.source.content.includes(fact.excerpt)));
  return {
    link: replaceEvidence(question, before, link, fits),
    graph: replaceEvidence(
      question,
      before,
      route.map(({ source }) => source),
      fits,
    ),
    routeExists: route.length > 0,
  };
}

async function scoreCase({
  env,
  item,
  fixture,
  titles,
  forbidden,
  controls,
  actors,
}) {
  const result = await env.probe(
    'acceptance-reader',
    item.question,
    fixture.topK,
  );
  const before = result.baseline.items;
  const allowed = (source) =>
    Object.hasOwn(titles, source.documentId) &&
    !forbidden.has(source.documentId);
  assert.ok(before.every(allowed), item.id);
  assert.ok(
    result.paths.flatMap(({ relations }) => relations).every(allowed),
    item.id,
  );
  const started = performance.now();
  const arms = selectArms(item.question, before, controls);
  const diagnosticMs = Math.round(performance.now() - started);
  const row = {
    id: item.id,
    group: item.group,
    baselineCoverage: covered(item.proof, before, titles),
    legacyPaths: result.paths.length,
    baselineMs: Math.round(result.baselineMs),
    diagnosticMs,
    routeExists: arms.routeExists,
  };
  for (const key of ['link', 'graph']) {
    const selected = arms[key];
    assert.equal(selected.length, before.length, item.id);
    assert.ok(selected.every(allowed), item.id);
    const added = selected.filter((source) => !before.includes(source));
    for (const source of added) {
      const route = `/documents/${source.documentId}/source?${new URLSearchParams(source.sourceReference)}`;
      assert.equal(
        (await actors.reader('GET', route)).excerpt,
        source.content.slice(0, 4000),
      );
      await actors.outsider('GET', route, undefined, 403);
    }
    row[`${key}Coverage`] = covered(item.proof, selected, titles);
    row[`${key}Added`] = added.map(
      ({ title, chunkIndex }) => `${title}:${chunkIndex}`,
    );
  }
  if (item.withheldProof) {
    const control = await env.probe(
      'acceptance-outsider',
      item.question,
      fixture.topK,
    );
    row.access = await verifyWithheld(
      item,
      control,
      titles,
      actors.reader,
      actors.outsider,
    );
  }
  return row;
}

module.exports = { scoreCase, selectArms };
