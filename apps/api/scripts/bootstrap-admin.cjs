const { readFileSync } = require('node:fs');
const { Client } = require('pg');
const { parseArgs } = require('node:util');
const { hash } = require('bcryptjs');

const legacyHash =
  '$2b$10$lf0QzUcRA5fPq0rHmhqSQexG6pIOTzet/QBEBcR43Nv4K4lRxUc7.';

async function saveAdministrator(client, username, passwordHash) {
  await client.query('BEGIN');
  try {
    // Serialize concurrent first-run commands before checking for an administrator.
    await client.query('LOCK TABLE kh_user IN SHARE ROW EXCLUSIVE MODE');
    const rotated = await client.query(
      "UPDATE kh_user SET password_hash = $1, super_admin = TRUE, updated_at = NOW() WHERE username = $2 AND role = 'ADMIN' AND password_hash = $3",
      [passwordHash, username, legacyHash],
    );
    if (!rotated.rowCount) {
      const existing = await client.query(
        "SELECT 1 FROM kh_user WHERE role = 'ADMIN' AND active LIMIT 1",
      );
      if (existing.rowCount)
        throw new Error('An active administrator already exists');
      await client.query(
        "INSERT INTO kh_user (username, display_name, password_hash, role, super_admin) VALUES ($1, $1, $2, 'ADMIN', TRUE)",
        [username, passwordHash],
      );
    }
    await client.query(
      `INSERT INTO kh_workspace_member (workspace_id, user_id, role)
       SELECT '00000000-0000-4000-8000-000000000001', id, 'ADMIN' FROM kh_user WHERE username = $1
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'ADMIN'`,
      [username],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function promoteAdministrator(client, username) {
  const result = await client.query(
    `UPDATE kh_user SET super_admin = TRUE, updated_at = NOW()
     WHERE username = $1 AND role = 'ADMIN' AND active AND password_hash <> $2`,
    [username, legacyHash],
  );
  if (!result.rowCount)
    throw new Error(
      'Expected an active administrator with a configured password',
    );
}

function bootstrapPassword() {
  const password = (
    process.env.KNOWBASE_ADMIN_PASSWORD ||
    (process.env.KNOWBASE_ADMIN_PASSWORD_FILE
      ? readFileSync(process.env.KNOWBASE_ADMIN_PASSWORD_FILE, 'utf8')
      : '')
  ).replace(/\r?\n$/, '');
  if (Buffer.byteLength(password) < 16 || Buffer.byteLength(password) > 72)
    throw new Error('Set an administrator password of 16 to 72 UTF-8 bytes');
  return password;
}

async function main() {
  const { values } = parseArgs({
    options: { 'promote-existing': { type: 'boolean' } },
  });
  const promote = values['promote-existing'];
  try {
    process.loadEnvFile();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const configuredUsername = process.env.KNOWBASE_ADMIN_USERNAME?.trim();
  if (promote && !configuredUsername)
    throw new Error(
      'Set KNOWBASE_ADMIN_USERNAME to the administrator to promote',
    );
  const username = configuredUsername || 'admin';
  if (username.length > 128) throw new Error('Invalid administrator username');
  const password = promote ? undefined : bootstrapPassword();
  const client = new Client({
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT || 5432),
    database: process.env.POSTGRES_DB,
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD_FILE
      ? readFileSync(process.env.POSTGRES_PASSWORD_FILE, 'utf8').replace(
          /\r?\n$/,
          '',
        )
      : process.env.POSTGRES_PASSWORD,
  });
  await client.connect();
  try {
    if (promote) {
      await promoteAdministrator(client, username);
      console.log('Super administrator enabled.');
    } else {
      await saveAdministrator(client, username, await hash(password, 12));
      console.log('Super administrator initialized.');
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      error.severity
        ? 'Administrator database operation failed (' + error.code + ')'
        : error.message,
    );
    process.exitCode = 1;
  });
}

module.exports = { saveAdministrator, promoteAdministrator };
