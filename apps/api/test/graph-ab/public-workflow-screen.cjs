const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { loadHoldout } = require('./holdout.cjs');

function readPublicManifest(baseBytes, expansionBytes) {
  const base = JSON.parse(baseBytes);
  assert.equal(base.schema, 'graph-public-workflows-v1');
  if (!expansionBytes) return base;
  const extra = JSON.parse(expansionBytes);
  assert.equal(extra.schema, 'graph-public-workflows-v2');
  assert.equal(
    extra.baseFixtureSha256,
    createHash('sha256').update(baseBytes).digest('hex'),
    'The v1 freeze changed',
  );
  assert.deepEqual(Object.keys(extra).sort(), [
    'baseFixtureSha256',
    'cases',
    'documents',
    'schema',
  ]);
  assert.ok(Array.isArray(extra.cases) && extra.cases.length > 0);
  assert.ok(Object.keys(extra.documents).length > 0);
  const ids = new Set(base.cases.map((item) => item.id));
  for (const title of Object.keys(extra.documents))
    assert.ok(
      !Object.hasOwn(base.documents, title),
      `Duplicate source: ${title}`,
    );
  for (const item of extra.cases) {
    assert.ok(!ids.has(item.id), `Duplicate case: ${item.id}`);
    ids.add(item.id);
    assert.ok(
      item.proof.some(([title]) => Object.hasOwn(extra.documents, title)),
      `${item.id}: must use new source evidence`,
    );
  }
  return {
    ...base,
    ...extra,
    documents: { ...base.documents, ...extra.documents },
    cases: [...base.cases, ...extra.cases],
  };
}

function readFullPublicManifest(baseBytes, expansionBytes, fullBytes) {
  const full = JSON.parse(fullBytes);
  assert.equal(full.schema, 'graph-public-workflows-v3');
  assert.deepEqual(Object.keys(full).sort(), [
    'expansionFixtureSha256',
    'schema',
    'sourceAliases',
  ]);
  assert.equal(
    full.expansionFixtureSha256,
    createHash('sha256').update(expansionBytes).digest('hex'),
    'The v2 freeze changed',
  );
  const fixture = readPublicManifest(baseBytes, expansionBytes);
  const aliases = full.sourceAliases;
  const restricted = new Set(fixture.restricted);
  for (const [alias, title] of Object.entries(aliases)) {
    const original = fixture.documents[alias];
    const canonical = fixture.documents[title];
    assert.ok(
      original &&
        canonical &&
        !Object.hasOwn(aliases, title) &&
        original.path === canonical.path &&
        original.sha256 === canonical.sha256 &&
        restricted.has(alias) === restricted.has(title),
      `Invalid full-source alias: ${alias}`,
    );
  }
  const documents = {};
  const paths = new Set();
  for (const [title, { path, sha256 }] of Object.entries(fixture.documents)) {
    if (Object.hasOwn(aliases, title)) continue;
    assert.ok(!paths.has(path), `Full source uploaded twice: ${path}`);
    paths.add(path);
    documents[title] = { path, sha256 };
  }
  const resolve = (title) =>
    Object.hasOwn(aliases, title) ? aliases[title] : title;
  const remap = (proof) =>
    proof.map(([title, quote]) => [resolve(title), quote]);
  return {
    ...fixture,
    schema: full.schema,
    expansionFixtureSha256: full.expansionFixtureSha256,
    documents,
    restricted: [...new Set(fixture.restricted.map(resolve))],
    cases: fixture.cases.map((item) => ({
      ...item,
      proof: remap(item.proof),
      ...(item.withheldProof && { withheldProof: remap(item.withheldProof) }),
    })),
  };
}

async function readUpstream(revision, file) {
  const response = await fetch(
    `https://raw.githubusercontent.com/kubernetes/website/${revision}/content/en/${file}`,
    { redirect: 'error', signal: AbortSignal.timeout(10000) },
  );
  assert.ok(response.ok, `Upstream source unavailable: ${file}`);
  return Buffer.from(await response.arrayBuffer());
}

async function loadPublicWorkflows(fixture, read = readUpstream) {
  assert.match(
    fixture.schema,
    /^(?:graph-public-workflows-v[123]|graph-public-independent-v1)$/u,
  );
  const loaded = await loadHoldout(fixture, undefined, read);
  for (const item of loaded.cases.filter(isMultihop))
    assert.ok(
      new Set(item.proof.map(([title]) => title)).size >= 2,
      `${item.id}: multi-hop proof must cross source documents`,
    );
  return loaded;
}

function isMultihop(item) {
  return ['identity', 'temporal'].includes(item.group);
}

function summarizeScreen(cases, first, second) {
  const ids = cases.map((item) => item.id);
  assert.deepEqual(
    first.map((row) => row.id),
    ids,
  );
  assert.deepEqual(
    second.map((row) => row.id),
    ids,
  );
  const report = {
    multihopCases: cases.filter(isMultihop).length,
    baselineCompleteBoth: [],
    stableMultihopGaps: [],
    textRecoveredBoth: [],
    unresolvedBoth: [],
    unstableBaseline: [],
    unstableTextControl: [],
    unindexed: [],
    textRegressions: [],
    accessVerified: [],
  };
  for (const [index, item] of cases.entries()) {
    const a = first[index];
    const b = second[index];
    assert.deepEqual(a.indexedCoverage, b.indexedCoverage, item.id);
    for (const row of [a, b])
      for (const column of [
        'indexedCoverage',
        'baselineCoverage',
        'candidateCoverage',
      ])
        assert.ok(
          row[column].length === item.proof.length &&
            row[column].every((covered) => typeof covered === 'boolean'),
          `${item.id}: invalid ${column}`,
        );
    if (item.group === 'access') {
      assert.ok(
        [a, b].every((row) => row.access?.forbiddenSources > 0),
        item.id,
      );
      report.accessVerified.push(item.id);
      continue;
    }
    if (!a.indexedCoverage.every(Boolean)) report.unindexed.push(item.id);
    if (
      [a, b].some((row) =>
        row.baselineCoverage.some(
          (hit, position) => hit && !row.candidateCoverage[position],
        ),
      )
    )
      report.textRegressions.push(item.id);
    const stableBase = isDeepStrictEqual(
      a.baselineCoverage,
      b.baselineCoverage,
    );
    const stableText = isDeepStrictEqual(
      a.candidateCoverage,
      b.candidateCoverage,
    );
    const textFailed = [a, b].some((row) => row.control?.failed);
    if (textFailed) (report.textFailures ??= []).push(item.id);
    if (!stableBase) report.unstableBaseline.push(item.id);
    if (!stableText) report.unstableTextControl.push(item.id);
    if (!isMultihop(item) || !a.indexedCoverage.every(Boolean) || !stableBase)
      continue;
    if (a.baselineCoverage.every(Boolean)) {
      report.baselineCompleteBoth.push(item.id);
      continue;
    }
    report.stableMultihopGaps.push(item.id);
    if (stableText && !textFailed)
      report[
        a.candidateCoverage.every(Boolean)
          ? 'textRecoveredBoth'
          : 'unresolvedBoth'
      ].push(item.id);
  }
  return report;
}

module.exports = {
  readPublicManifest,
  readFullPublicManifest,
  loadPublicWorkflows,
  summarizeScreen,
};
