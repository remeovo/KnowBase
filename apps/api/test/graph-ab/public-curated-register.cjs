const assert = require('node:assert/strict');
const { bindTrialRoutes, writeTrialRoutes } = require('./oracle-routes.cjs');
const { createReviewRegister } = require('./public-curated-scope.cjs');

async function stageReviewed(env, titles, routes, manifest) {
  assert.equal(manifest.schema, 'graph-curated-reviewed-support-v1');
  const entries = [];
  const graphEdges = [];
  const supportChunks = [];
  for (const [profile, { route, supports }] of Object.entries(
    manifest.profiles,
  )) {
    const definitions = route.map((id) => {
      assert.ok(Object.hasOwn(routes, id), id);
      return routes[id];
    });
    const bound = await bindTrialRoutes(env, titles, [
      ...definitions,
      ...supports,
    ]);
    graphEdges.push(...bound.slice(0, route.length));
    supportChunks.push(...bound.slice(route.length));
    const references = bound.map(
      ({ documentId, version, generation, chunkId, quote, kind }) => ({
        documentId,
        version,
        generation,
        chunkId,
        quote,
        kind,
      }),
    );
    entries.push({
      profile,
      hops: references.slice(0, route.length),
      supports: references.slice(route.length),
    });
  }
  createReviewRegister(entries);
  if (supportChunks.length) {
    const current = await env.graph.executeQuery(
      `UNWIND $supports AS support
       MATCH (chunk:DocumentChunk {id:support.chunkId, documentId:support.documentId, generationId:support.generation})
       WHERE chunk.content = support.content
       RETURN count(chunk) AS total`,
      { supports: supportChunks },
      { routing: 'READ' },
    );
    assert.equal(
      current.records[0].get('total').toNumber(),
      supportChunks.length,
      'Reviewed support KG/RAG chunk mismatch',
    );
  }
  const written = await writeTrialRoutes(env, graphEdges, 'curated');
  assert.deepEqual(await env.request({ reviewedEvidenceRegister: entries }), {
    bound: entries.length,
  });
  return {
    written,
    supports: entries.flatMap(({ supports }) => supports).length,
  };
}

module.exports = { stageReviewed };
