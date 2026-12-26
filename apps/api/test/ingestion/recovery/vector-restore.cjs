const assert = require('node:assert/strict');

async function restoreVector(service, source) {
  const routes = service('indexing/vector-route.store.js', 'VectorRouteStore');
  const migration = service(
    'pipeline/semantic-index/vector-migration.service.js',
    'VectorMigrationService',
  );
  const switches = service(
    'pipeline/semantic-index/vector-switch.service.js',
    'VectorSwitchService',
  );
  const original = await routes.current();
  assert.equal(original?.backend, 'milvus');
  const snapshots = await routes.snapshots();
  assert.ok(snapshots.length > 0);
  const [admin] = await source.query(
    "SELECT id FROM kh_user WHERE role='ADMIN' AND active LIMIT 1",
  );
  await migration.verify(original, snapshots, false);
  await switches.switch(admin.id, original.name, 'elasticsearch');
  const next = await switches.prepare(admin.id);
  assert.notEqual(next.name, original.name);
  for (const snapshot of snapshots)
    assert.equal(
      await migration.backfill(snapshot.documentId, next.name),
      true,
    );
  await switches.switch(admin.id, next.name, 'milvus');
  assert.deepEqual(await routes.snapshots(), snapshots);
}

module.exports = { restoreVector };
