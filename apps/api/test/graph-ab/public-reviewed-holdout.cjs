const assert = require('node:assert/strict');
const { normalizeText } = require('./evidence.cjs');
const { digest } = require('./public-independent-fixture.cjs');
const { scopes } = require('./public-curated-scope.cjs');

const repositories = ['kubernetes/kubernetes', 'openshift/openshift-docs'];
const sha256 = /^[a-f0-9]{64}$/u;
const names = /^[a-z][a-z0-9-]+$/u;
const sourcePath =
  /^(?:pkg\/controller\/|staging\/src\/k8s\.io\/|modules\/)(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:go|adoc)$/u;

async function readSource(repository, revision, file) {
  const response = await fetch(
    `https://raw.githubusercontent.com/${repository}/${revision}/${file}`,
    {
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    },
  );
  assert.ok(response.ok, `Unavailable frozen source ${file}`);
  return Buffer.from(await response.arrayBuffer());
}

async function loadReviewedHoldout(manifest, scopeBytes, read = readSource) {
  assert.equal(manifest.schema, 'graph-public-reviewed-holdout-v1');
  assert.equal(
    digest(scopeBytes),
    manifest.scopeSha256,
    'Scoped review policy changed',
  );
  assert.deepEqual(Object.keys(manifest.repositories).sort(), repositories);
  const documents = Object.fromEntries(
    await Promise.all(
      Object.entries(manifest.documents).map(async ([title, definition]) => {
        const [repository, file, expectedDigest, start, end] = definition;
        assert.match(title, names);
        assert.ok(repositories.includes(repository));
        assert.match(file, sourcePath);
        assert.match(expectedDigest, sha256);
        const revision = manifest.repositories[repository];
        assert.match(revision, /^[a-f0-9]{40}$/u);
        const raw = await read(repository, revision, file);
        assert.equal(digest(raw), expectedDigest, file);
        const lines = raw.toString('utf8').split('\n');
        assert.ok(
          Number.isSafeInteger(start) &&
            Number.isSafeInteger(end) &&
            start > 0 &&
            start <= end &&
            end <= lines.length,
        );
        const excerpt = lines.slice(start - 1, end).join('\n');
        assert.doesNotMatch(excerpt, /^\s*Route:/mu);
        return [title, excerpt];
      }),
    ),
  );

  const workflows = {};
  const seenCases = new Set();
  const seenProfiles = new Set();
  const usedRoutes = new Set();
  for (const item of manifest.cases) {
    assert.match(item.id, names);
    assert.ok(!seenCases.has(item.id) && item.question.trim());
    seenCases.add(item.id);
    for (const [title, fragment] of item.proof) {
      assert.ok(
        documents[title] &&
          normalizeText(fragment) &&
          normalizeText(documents[title]).includes(normalizeText(fragment)),
        item.id,
      );
    }
    if (!item.profile) continue;
    assert.ok(
      Object.hasOwn(scopes, item.profile) &&
        !seenProfiles.has(item.profile) &&
        item.proof.length > 1,
    );
    seenProfiles.add(item.profile);
    const profile = scopes[item.profile];
    const { route, supports } = manifest.reviewed.profiles[item.profile];
    const hops = route.map((id) => {
      assert.ok(Object.hasOwn(manifest.routes, id) && !usedRoutes.has(id));
      usedRoutes.add(id);
      return manifest.routes[id];
    });
    assert.deepEqual(
      hops.map(({ kind }) => kind),
      profile.kinds,
    );
    assert.deepEqual([hops[0].from, hops.at(-1).to], profile.endpoints);
    assert.ok(
      hops.slice(1).every(({ from }, index) => from === hops[index].to),
    );
    assert.ok(new Set(hops.map(({ document }) => document)).size > 1);
    for (const { document, quote } of [...hops, ...supports])
      assert.ok(
        documents[document]?.split('\n').some((line) => line.trim() === quote),
        document,
      );
    workflows[item.id] = route;
  }
  assert.equal(seenProfiles.size, Object.keys(scopes).length);
  assert.equal(usedRoutes.size, Object.keys(manifest.routes).length);
  return {
    ...manifest,
    documents,
    workflows,
    sameEndpointControls: manifest.cases
      .filter((item) => !item.profile)
      .map(({ id }) => id),
    topK: 5,
    restricted: [],
    markdown: true,
  };
}

module.exports = { loadReviewedHoldout };
