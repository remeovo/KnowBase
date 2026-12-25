const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { eventually } = require('../ingestion/acceptance/environment.cjs');

const sourceRoute = (item) =>
  `/documents/${item.documentId}/source?${new URLSearchParams(item.sourceReference)}`;

async function verifyReadback(source, actors) {
  const route = sourceRoute(source);
  assert.equal(
    (await actors.reader('GET', route)).excerpt,
    source.content.slice(0, 4000),
  );
  await actors.outsider('GET', route, undefined, 403);
}

async function withChangedHead(env, source, pipeline, operation) {
  assert.match(env.project, /^knowbase-acceptance-[0-9a-f]{8}$/u);
  const [revision] = source.sourceIndexRevisions.filter(
    (item) =>
      item.pipeline === pipeline && item.documentId === source.documentId,
  );
  assert.ok(revision);
  const replace = async (before, after) => {
    const [rows] = await env.source.query(
      `UPDATE kh_index_head SET generation=$1
       WHERE document_id=$2 AND pipeline=$3 AND version=$4 AND generation=$5 AND NOT deleted
       RETURNING generation`,
      [after, revision.documentId, pipeline, revision.version, before],
    );
    assert.deepEqual(rows, [{ generation: after }]);
  };
  const generation = randomUUID();
  await replace(revision.generation, generation);
  try {
    return await operation();
  } finally {
    await replace(generation, revision.generation);
  }
}

async function withPrivatePolicy(env, source, operation) {
  assert.match(env.project, /^knowbase-acceptance-[0-9a-f]{8}$/u);
  const version = source.sourceReference.version;
  const replace = async (before, after) => {
    const [rows] = await env.source.query(
      `UPDATE kh_document SET permissions=jsonb_set(permissions,'{visibility}',to_jsonb($1::text))
       WHERE id=$2 AND version=$3 AND status='PUBLISHED' AND permissions->>'visibility'=$4
       RETURNING id`,
      [after, source.documentId, version, before],
    );
    assert.deepEqual(rows, [{ id: source.documentId }]);
  };
  await replace('TEAM', 'PRIVATE');
  try {
    return await operation();
  } finally {
    await replace('PRIVATE', 'TEAM');
  }
}

async function publishNextRevision(env, source, actors) {
  const { documentId, sourceReference } = source;
  const version = sourceReference.version + 1;
  const document = `/documents/${documentId}`;
  await actors.owner('PATCH', document, { tags: 'curated-lifecycle-revision' });
  await actors.owner('POST', `${document}/submit-review`, {}, 201);
  await actors.admin('POST', `${document}/review`, { approved: true }, 201);
  await eventually(
    async () => {
      const rows = await env.source.query(
        `SELECT pipeline FROM kh_index_head
        WHERE document_id=$1 AND version=$2 AND pipeline IN ('kg','rag') AND NOT deleted`,
        [documentId, version],
      );
      return rows.length === 2;
    },
    'curated source next publication',
    120000,
  );
  return version;
}

async function checkLifecycle(
  env,
  fixture,
  item,
  actors,
  checkpoint = () => {},
) {
  const probe = () =>
    env.probe('acceptance-reader', item.question, fixture.topK);
  const before = await probe();
  assert.equal(before.routeReadFailure, null);
  assert.ok(before.proved.length >= 2);
  const source = before.proved.at(-1);
  assert.ok(before.proved.some((hop) => hop.documentId !== source.documentId));
  const requireEmpty = async () => {
    const changed = await probe();
    assert.equal(changed.routeReadFailure, null);
    assert.deepEqual(changed.proved, []);
    assert.deepEqual(changed.candidate.items, changed.baseline.items);
  };
  await withPrivatePolicy(env, source, async () => {
    await requireEmpty();
    await actors.reader('GET', sourceRoute(source), undefined, 403);
  });
  await verifyReadback(source, actors);
  await checkpoint({ permissionRejected: 403 });
  await withChangedHead(env, source, 'kg', async () => {
    await requireEmpty();
    await verifyReadback(source, actors);
  });
  await withChangedHead(env, source, 'rag', async () => {
    await requireEmpty();
    await actors.reader('GET', sourceRoute(source), undefined, 409);
  });
  await checkpoint({ staleKgNoPath: true, staleRagRejected: 409 });
  const restored = await probe();
  assert.equal(restored.routeReadFailure, null);
  assert.deepEqual(restored.proved, before.proved);
  await verifyReadback(source, actors);
  await checkpoint({ restoredHops: restored.proved.length });
  const version = await publishNextRevision(env, source, actors);
  await requireEmpty();
  await actors.reader('GET', sourceRoute(source), undefined, 409);
  await checkpoint({ newVersion: version, oldVersionRejected: 409 });
}

module.exports = {
  checkLifecycle,
  verifyReadback,
  withChangedHead,
  withPrivatePolicy,
};
