const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  saveAdministrator,
  promoteAdministrator,
} = require('../../scripts/bootstrap-admin.cjs');

function clientWith(rowCounts) {
  const operations = [];
  return {
    operations,
    async query(sql, parameters) {
      operations.push({ sql, parameters });
      return { rowCount: rowCounts.get(sql.split(' ')[0]) ?? 0 };
    },
  };
}

test('creates the first administrator under a transaction and binds values', async () => {
  const client = clientWith(new Map());
  await saveAdministrator(client, 'owner', 'password-hash');
  assert.deepEqual(
    client.operations.map(({ sql }) => sql.split(' ')[0]),
    ['BEGIN', 'LOCK', 'UPDATE', 'SELECT', 'INSERT', 'INSERT', 'COMMIT'],
  );
  assert.match(client.operations[4].sql, /super_admin.*'ADMIN', TRUE/);
  assert.deepEqual(client.operations[4].parameters, ['owner', 'password-hash']);
});

test('rotates the historical initializer and refuses to overwrite existing administrators', async () => {
  const seeded = clientWith(new Map([['UPDATE', 1]]));
  await saveAdministrator(seeded, 'admin', 'password-hash');
  assert.deepEqual(
    seeded.operations.map(({ sql }) => sql.split(' ')[0]),
    ['BEGIN', 'LOCK', 'UPDATE', 'INSERT', 'COMMIT'],
  );

  const configured = clientWith(new Map([['SELECT', 1]]));
  await assert.rejects(
    () => saveAdministrator(configured, 'admin', 'password-hash'),
    /already exists/,
  );
  assert.equal(configured.operations.at(-1).sql, 'ROLLBACK');
});

test('promotes only a named active administrator with a configured password', async () => {
  const configured = clientWith(new Map([['UPDATE', 1]]));
  await promoteAdministrator(configured, 'owner');
  const [{ sql, parameters }] = configured.operations;
  assert.match(sql, /SET super_admin = TRUE/);
  assert.match(
    sql,
    /WHERE username = \$1 AND role = 'ADMIN' AND active AND password_hash <> \$2/,
  );
  assert.equal(parameters[0], 'owner');
  assert.doesNotMatch(sql, /SET password_hash/);
  await assert.rejects(
    promoteAdministrator(clientWith(new Map()), 'member'),
    /active administrator/,
  );
});
