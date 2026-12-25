const assert = require('node:assert/strict');
const { digest } = require('./public-independent-fixture.cjs');
const { loadPublicWorkflows } = require('./public-workflow-screen.cjs');

const CURATED_KINDS = Object.freeze([
  'curated-rolls-out',
  'curated-owns',
  'curated-exposes',
  'curated-updates-discovery',
  'curated-describes-backend',
]);

async function loadCurated(parentBytes, overlay, endpoints, read) {
  assert.equal(overlay.schema, 'graph-public-curated-v1');
  assert.equal(
    digest(parentBytes),
    overlay.parentSha256,
    'Curated parent changed',
  );
  const parent = JSON.parse(parentBytes);
  const { title, ...source } = overlay.additionalDocument;
  assert.ok(!Object.hasOwn(parent.documents, title));
  const documents = { ...parent.documents, [title]: source };
  const cases = parent.cases.map((item) =>
    item.id === 'apply-rollout-owner-field'
      ? {
          ...item,
          proof: [
            ...item.proof,
            [
              title,
              'A new ReplicaSet is created, and the Deployment gradually scales it up',
            ],
          ],
        }
      : item,
  );
  const fixture = await loadPublicWorkflows(
    { ...parent, documents, cases },
    read,
  );
  const byId = new Map(cases.map((item) => [item.id, item]));
  const used = new Set();
  for (const [id, route] of Object.entries(overlay.workflows)) {
    const item = byId.get(id);
    assert.ok(
      item?.group === 'identity' && route.length >= 2 && route.length <= 3,
      id,
    );
    const hops = route.map((hop) => {
      assert.ok(Object.hasOwn(overlay.routes, hop) && !used.has(hop), hop);
      used.add(hop);
      const edge = overlay.routes[hop];
      assert.ok(CURATED_KINDS.includes(edge.kind), hop);
      assert.ok(!fixture.restricted.includes(edge.document), hop);
      assert.ok(
        fixture.documents[edge.document]
          ?.split('\n')
          .some((line) => line.trim() === edge.quote),
        hop,
      );
      for (const alias of [edge.from, edge.to])
        assert.match(alias, /^[a-z][a-z0-9-]{0,63}$/u);
      return edge;
    });
    assert.deepEqual(endpoints(item.question), [hops[0].from, hops.at(-1).to]);
    assert.ok(
      hops.slice(1).every((edge, index) => edge.from === hops[index].to),
      id,
    );
    assert.equal(
      new Set([hops[0].from, ...hops.map(({ to }) => to)]).size,
      hops.length + 1,
      id,
    );
    assert.ok(new Set(hops.map(({ document }) => document)).size > 1, id);
  }
  assert.equal(used.size, Object.keys(overlay.routes).length);
  assert.equal(Object.keys(overlay.workflows).length, 2);
  for (const id of overlay.sameEndpointControls)
    assert.ok(
      byId.has(id) &&
        !Object.hasOwn(overlay.workflows, id) &&
        endpoints(byId.get(id).question),
      id,
    );
  return { ...fixture, ...overlay, documents: fixture.documents };
}

module.exports = { CURATED_KINDS, loadCurated };
