const assert = require('node:assert/strict');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const { writeTrialRoutes } = require('./oracle-routes.cjs');

function routesFromChunks(head, hits, extract) {
  const routes = new Map();
  for (const { _source: chunk } of hits) {
    assert.equal(chunk.document_id, head.documentId);
    assert.equal(chunk.generation_id, head.rag);
    assert.equal(chunk.document_version, 1);
    assert.ok(
      Number.isSafeInteger(chunk.chunk_index) && chunk.chunk_index >= 0,
    );
    for (const fact of extract(chunk.content)) {
      const key = JSON.stringify([fact.from, fact.to, fact.kind, fact.quote]);
      if (routes.has(key)) continue;
      assert.ok(
        chunk.content.split('\n').some((line) => line.trim() === fact.quote),
      );
      routes.set(key, {
        ...fact,
        documentId: head.documentId,
        generation: head.kg,
        chunkId: `${head.documentId}:v1:c${chunk.chunk_index}:${head.kg}`,
        content: chunk.content,
      });
    }
  }
  return [...routes.values()];
}

async function stageNaturalRoutes(env, titles) {
  assert.match(env.project, /^knowbase-acceptance-[0-9a-f]{8}$/u);
  const { naturalRouteFacts } = load('pipeline/kg/natural-route-facts.js');
  const heads = await env.source.query(
    `SELECT rag.document_id AS "documentId", rag.generation AS rag, kg.generation AS kg
       FROM kh_index_head rag JOIN kh_index_head kg
         ON kg.document_id=rag.document_id AND kg.version=rag.version
      WHERE rag.document_id=ANY($1::uuid[]) AND rag.version=1
        AND rag.pipeline='rag' AND kg.pipeline='kg' AND NOT rag.deleted AND NOT kg.deleted`,
    [Object.keys(titles)],
  );
  assert.equal(heads.length, Object.keys(titles).length);
  const routes = [];
  for (const head of heads) {
    const result = await env.elastic.search({
      index: 'acceptance_chunks',
      size: 100,
      track_total_hits: true,
      sort: [{ chunk_index: 'asc' }],
      _source: [
        'document_id',
        'generation_id',
        'document_version',
        'chunk_index',
        'content',
      ],
      query: { term: { generation_id: head.rag } },
    });
    assert.ok(
      result.hits.hits.length &&
        result.hits.total.value === result.hits.hits.length,
    );
    routes.push(...routesFromChunks(head, result.hits.hits, naturalRouteFacts));
  }
  const written = await writeTrialRoutes(env, routes, 'natural');
  return {
    written,
    evidence: routes.map(({ from, to, kind, quote, documentId }) => ({
      from,
      to,
      kind,
      quote,
      document: titles[documentId],
    })),
    byKind: Object.fromEntries(
      ['stored-in', 'reused-by'].map((kind) => [
        kind,
        routes.filter((route) => route.kind === kind).length,
      ]),
    ),
    documents: [
      ...new Set(routes.map((route) => titles[route.documentId])),
    ].sort(),
  };
}

module.exports = { routesFromChunks, stageNaturalRoutes };
