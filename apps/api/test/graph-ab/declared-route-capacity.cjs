const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const neo4j = require('neo4j-driver');

const capacity = Object.freeze({
  visibleDocuments: 2000,
  branchesPerDocument: 4,
  edgesPerBranch: 3,
  concurrency: 16,
  concurrentRequests: 240,
  concurrentP95Ms: 1000,
});

async function addCapacityGraph(env, flows) {
  assert.match(env.project, /^knowbase-acceptance-[a-f0-9]{8}$/u);
  const { visibleDocuments, branchesPerDocument, edgesPerBranch } = capacity;
  const sites = flows.map(({ request }) => request);
  const rows = Array.from(
    { length: visibleDocuments + 2 * sites.length },
    (_, index) => ({
      documentId: randomUUID(),
      head: randomUUID(),
      edgeHead: randomUUID(),
      team: index >= visibleDocuments && index % 2 === 0 ? 'other' : 'quality',
      index,
    }),
  );
  await env.source.transaction(async (manager) => {
    await manager.query(
      `INSERT INTO kh_document
      (id, title, file_name, mime_type, storage_key, content_id, uploader_id, status, parse_status, team, permissions)
      SELECT "documentId", 'Capacity-only synthetic document', 'capacity.md', 'text/markdown',
             'capacity/' || "documentId", gen_random_uuid(), 'capacity-fixture', 'PUBLISHED', 'READY',
             team, '{"visibility":"TEAM"}'::jsonb
      FROM jsonb_to_recordset($1::jsonb) AS rows("documentId" uuid, team text)`,
      [JSON.stringify(rows)],
    );
    await manager.query(
      `INSERT INTO kh_index_head(document_id, pipeline, generation, version)
      SELECT "documentId", 'kg', head, 1
      FROM jsonb_to_recordset($1::jsonb) AS rows("documentId" uuid, head uuid)`,
      [JSON.stringify(rows)],
    );
  });
  for (let offset = 0; offset < rows.length; offset += 100) {
    const entries = rows.slice(offset, offset + 100).map((row) => {
      const control = row.index - visibleDocuments;
      const flow =
        sites[control < 0 ? row.index % sites.length : Math.floor(control / 2)];
      return {
        documentId: row.documentId,
        generation:
          control < 0 || row.team === 'other' ? row.head : row.edgeHead,
        kind: flow.kind,
        paths: Array.from(
          { length: control < 0 ? branchesPerDocument : 1 },
          (_, branch) => {
            const middle = [1, 2, 3].map(
              (hop) => `capacity.${row.documentId}-${branch}-${hop}`,
            );
            return [
              flow.fromId,
              ...middle.slice(0, edgesPerBranch - 1),
              control < 0 ? middle.at(-1) : flow.toId,
            ];
          },
        ),
      };
    });
    const result = await env.graph.executeQuery(
      `UNWIND $entries AS entry
      UNWIND entry.paths AS path
      UNWIND range(0, size(path) - 2) AS hop
      MERGE (source:RouteEntity {id:path[hop]})
      MERGE (target:RouteEntity {id:path[hop + 1]})
      CREATE (source)-[edge:KB_ROUTE {documentId:entry.documentId, generation:entry.generation,
        version:1, kind:entry.kind, capacityFixture:true}]->(target)
      RETURN count(edge) AS total`,
      { entries },
      { routing: neo4j.routing.WRITE },
    );
    assert.equal(
      result.records[0].get('total').toNumber(),
      entries.reduce(
        (total, { paths }) => total + paths.length * edgesPerBranch,
        0,
      ),
    );
  }
  const expected =
    visibleDocuments * branchesPerDocument * edgesPerBranch +
    2 * sites.length * edgesPerBranch;
  const result = await env.graph.executeQuery(
    'MATCH ()-[edge:KB_ROUTE {capacityFixture:true}]->() RETURN count(edge) AS total',
  );
  assert.equal(result.records[0].get('total').toNumber(), expected);
  return {
    documents: rows.length,
    syntheticEdges: expected,
    hiddenAlternates: sites.length,
    staleAlternates: sites.length,
  };
}

module.exports = { addCapacityGraph, capacity };
