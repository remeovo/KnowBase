const assert = require('node:assert/strict');

const hasLine = (content, quote) =>
  typeof content === 'string' &&
  content.split('\n').some((line) => line.trim() === quote);

function routeProof(fixture, ids) {
  return ids.map((id) => {
    assert.ok(Object.hasOwn(fixture.routes, id), id);
    const route = fixture.routes[id];
    return [route.document, route.quote];
  });
}

function validateOracle(
  fixture,
  kinds = ['forwards-to', 'archives-to'],
  textOnlyAccess = false,
) {
  const topology = new Set();
  for (const route of Object.values(fixture.routes)) {
    const { document, quote, from, to, kind } = route;
    for (const alias of [from, to])
      assert.match(alias, /^[a-z][a-z0-9_.-]{0,63}$/u);
    assert.notEqual(from, to);
    assert.ok(kinds.includes(kind), kind);
    assert.ok(quote.trim() && !quote.includes('\n'));
    assert.ok(hasLine(fixture.documents[document], quote), document);
    const key = JSON.stringify([from, kind, to]);
    assert.ok(!topology.has(key), key);
    topology.add(key);
  }
  for (const item of fixture.cases) {
    assert.ok(Array.isArray(item.route) && item.route.length <= 3, item.id);
    if (item.route.length) {
      assert.equal(item.group, 'identity', item.id);
      assert.deepEqual(routeProof(fixture, item.route), item.proof, item.id);
      const edges = item.route.map((id) => fixture.routes[id]);
      assert.ok(
        edges.slice(1).every((edge, index) => edges[index].to === edge.from),
        item.id,
      );
    }
    if (item.group === 'access') {
      if (
        textOnlyAccess &&
        Array.isArray(item.authorizedRoute) &&
        !item.authorizedRoute.length
      )
        continue;
      assert.ok(item.authorizedRoute.length > 0, item.id);
      assert.deepEqual(
        routeProof(fixture, item.authorizedRoute),
        item.withheldProof,
        item.id,
      );
    }
  }
}

async function seedOracle(env, titles, fixture, namespace = 'oracle') {
  assert.match(env.project, /^knowbase-acceptance-[0-9a-f]{8}$/u);
  assert.ok(['oracle', 'curated'].includes(namespace));
  const routes = await bindTrialRoutes(
    env,
    titles,
    Object.values(fixture.routes),
  );
  return writeTrialRoutes(env, routes, namespace);
}

async function bindTrialRoutes(env, titles, definitions) {
  assert.match(env.project, /^knowbase-acceptance-[0-9a-f]{8}$/u);
  const heads = await env.source.query(
    `SELECT document_id AS "documentId", pipeline, generation FROM kh_index_head
     WHERE document_id=ANY($1::uuid[]) AND pipeline IN ('kg', 'rag') AND version=1 AND NOT deleted`,
    [Object.keys(titles)],
  );
  const idsByTitle = new Map(
    Object.entries(titles).map(([id, title]) => [title, id]),
  );
  const generation = (documentId, pipeline) => {
    const matches = heads.filter(
      (row) => row.documentId === documentId && row.pipeline === pipeline,
    );
    assert.equal(matches.length, 1, `${documentId}: ${pipeline}`);
    return matches[0].generation;
  };
  const routes = [];
  for (const route of definitions) {
    const documentId = idsByTitle.get(route.document);
    assert.ok(documentId, route.document);
    const kg = generation(documentId, 'kg');
    const rag = generation(documentId, 'rag');
    const result = await env.elastic.search({
      index: 'acceptance_chunks',
      size: 100,
      track_total_hits: true,
      _source: ['chunk_index', 'content'],
      query: { term: { generation_id: rag } },
    });
    assert.equal(result.hits.total.value, result.hits.hits.length);
    const chunks = result.hits.hits
      .map((hit) => hit._source)
      .filter((chunk) => hasLine(chunk.content, route.quote))
      .sort((left, right) => left.chunk_index - right.chunk_index);
    assert.ok(
      chunks.length,
      `${route.document}: missing exact RAG source line`,
    );
    const [chunk] = chunks;
    routes.push({
      ...route,
      documentId,
      version: 1,
      generation: kg,
      chunkId: `${documentId}:v1:c${chunk.chunk_index}:${kg}`,
      content: chunk.content,
    });
  }
  return routes;
}

async function writeTrialRoutes(env, routes, namespace) {
  assert.match(env.project, /^knowbase-acceptance-[0-9a-f]{8}$/u);
  assert.ok(['oracle', 'natural', 'curated'].includes(namespace));
  const session = env.graph.session();
  try {
    return await session.executeWrite(async (transaction) => {
      const existing = await transaction.run(
        'MATCH ()-[edge:KB_ROUTE]->() RETURN count(edge) AS total',
      );
      assert.equal(existing.records[0].get('total').toNumber(), 0);
      const result = await transaction.run(
        `UNWIND $routes AS route
         MATCH (chunk:DocumentChunk {id:route.chunkId, documentId:route.documentId, generationId:route.generation})
         WHERE chunk.content = route.content
         MERGE (source:RouteEntity {id:$namespace + '.' + route.from})
         MERGE (target:RouteEntity {id:$namespace + '.' + route.to})
         CREATE (source)-[edge:KB_ROUTE {chunkId:route.chunkId, quote:route.quote}]->(target)
         SET edge.documentId=route.documentId, edge.generation=route.generation,
             edge.version=1, edge.kind=route.kind, edge.fromAlias=route.from, edge.toAlias=route.to
         RETURN count(edge) AS total`,
        { routes, namespace },
      );
      const total = result.records[0].get('total').toNumber();
      assert.equal(
        total,
        routes.length,
        'KG/RAG chunk mismatch; rolling back trial writes',
      );
      return total;
    });
  } finally {
    await session.close();
  }
}

function verifyOraclePath(fixture, ids, proved, titles) {
  assert.deepEqual(
    proved.flatMap((source) =>
      source.directedRouteQuotes.map((quote) => [
        titles[source.documentId],
        quote,
      ]),
    ),
    routeProof(fixture, ids),
  );
}

module.exports = {
  bindTrialRoutes,
  seedOracle,
  validateOracle,
  verifyOraclePath,
  writeTrialRoutes,
};
