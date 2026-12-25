const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { cp, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { hash } = require('bcryptjs');
const { setTimeout: delay } = require('node:timers/promises');
const { parseEnv, promisify } = require('node:util');
const {
  createLocalSettings,
  renderApiEnv,
} = require('../../../../deploy/init-local-env.cjs');
const { readAlerts } = require('../../scripts/pipeline-alert.cjs');

const root = resolve(__dirname, '../../../..');
const apiDirectory = join(root, 'apps/api');
const exec = promisify(execFile);
const docker = async (...args) =>
  (await exec('docker', args, { cwd: root })).stdout.trim();

async function waitFor(check, getFailure = () => '') {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const failure = getFailure();
    if (failure) throw new Error(failure);
    if (await check().catch(() => false)) return;
    await delay(100);
  }
  assert.fail('Timed out waiting for isolated service');
}

async function container(t, image, port, args) {
  const name = 'knowbase-release-' + randomUUID();
  t.after(() => docker('rm', '-fv', name).catch(() => {}));
  await docker(
    'run',
    '-d',
    '--name',
    name,
    '-p',
    '127.0.0.1::' + port,
    ...args,
    image,
  );
  const endpoint = await docker('port', name, String(port));
  return { name, endpoint };
}

async function verifyEvaluationAccess(request, member, admin, superAdmin) {
  const files = 'evaluation/files';
  const cases = `${files}/cases.json`;
  const grants = 'evaluation/grants';
  const grant = `${grants}/${member.user.id}`;
  const get = (actor, path) => request('GET', path, actor?.accessToken);
  const put = (actor, path, body) =>
    request('PUT', path, actor.accessToken, body);
  assert.equal((await get(null, files)).status, 401);
  for (const actor of [admin, member]) {
    for (const path of [files, cases, `${files}/baseline.json`])
      assert.equal((await get(actor, path)).status, 403);
    assert.equal((await put(actor, cases, {})).status, 403);
  }
  assert.equal(superAdmin.user.superAdmin, true);
  const accounts = await (await get(superAdmin, grants)).json();
  assert.deepEqual(
    accounts.map(({ username }) => username),
    ['fixture-admin', 'fixture-member', 'fixture-super'],
  );
  assert.equal(
    accounts.some((item) => 'passwordHash' in item),
    false,
  );
  assert.equal(
    (await put(superAdmin, grant, { enabled: 'true' })).status,
    400,
  );
  assert.equal(
    (await put(superAdmin, grant, { enabled: true, role: 'ADMIN' })).status,
    400,
  );
  assert.equal((await put(member, grant, { enabled: true })).status, 403);
  assert.equal((await put(admin, grant, { enabled: true })).status, 200);
  const current = await (await get(member, 'auth/me')).json();
  assert.equal(current.evaluationMaintainer, true);
  assert.equal(current.role, 'MEMBER');
  assert.equal((await get(member, grants)).status, 403);
  assert.equal((await get(member, 'answer-feedback')).status, 403);
  assert.equal((await get(member, 'users')).status, 403);
  assert.equal(
    (await get(member, `${files}/%2E%2E%2Fpackage.json`)).status,
    404,
  );
  const catalog = await get(member, files);
  assert.equal(catalog.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await catalog.json(), [
    { name: 'cases.json', editable: true },
    { name: 'baseline.json', editable: false },
  ]);
  const baseline = await (
    await get(member, `${files}/baseline.json`)
  ).json();
  assert.equal(
    JSON.parse(baseline.content).schema,
    'knowbase-rag-regression-baseline-v1',
  );
  const original = await (await get(superAdmin, cases)).json();
  assert.equal(original.revision, 0);
  assert.ok(JSON.parse(original.content).cases.length > 0);
  const invalid = { revision: 0, content: '{"cases":[]}' };
  assert.equal((await put(member, cases, invalid)).status, 400);
  const dataset = JSON.parse(original.content);
  dataset.cases.push(dataset.cases[0]);
  assert.equal(
    (
      await put(member, cases, {
        revision: 0,
        content: JSON.stringify(dataset),
      })
    ).status,
    400,
  );
  assert.equal((await (await get(member, cases)).json()).revision, 0);
  assert.equal(
    (await put(superAdmin, `${files}/baseline.json`, invalid)).status,
    404,
  );
  const save = (actor, revision, suffix) =>
    put(actor, cases, { revision, content: original.content + suffix });
  for (const revision of [0, 1]) {
    const attempts = await Promise.all([
      save(member, revision, ' '),
      save(superAdmin, revision, '\n'),
    ]);
    assert.deepEqual(
      attempts.map(({ status }) => status).sort(),
      [200, 409],
    );
    const accepted = await attempts.find(({ ok }) => ok).json();
    assert.equal(accepted.revision, revision + 1);
    assert.deepEqual(await (await get(member, cases)).json(), accepted);
  }
  assert.equal(
    (await put(superAdmin, grant, { enabled: false })).status,
    200,
  );
  assert.equal((await get(member, cases)).status, 403);
  assert.equal((await save(member, 2, ' ')).status, 403);
  const adminGrant = `${grants}/${admin.user.id}`;
  assert.equal(
    (await put(superAdmin, adminGrant, { enabled: true })).status,
    200,
  );
  assert.equal((await get(admin, cases)).status, 200);
  assert.equal((await get(admin, grants)).status, 200);
  assert.equal((await (await get(admin, 'auth/me')).json()).role, 'ADMIN');
}

async function verifyOrganization(request, member, admin, superAdmin) {
  const teams = 'organization/teams';
  const members = 'organization/members';
  const route = `${members}/${member.user.id}`;
  const call = (actor, method, path, body) =>
    request(method, path, actor?.accessToken, body);
  const account = {
    username: 'new-account',
    displayName: 'New Account',
    password: 'isolated account fixture',
  };
  assert.equal((await call(null, 'GET', teams)).status, 401);
  const docs = await call(member, 'GET', 'documents');
  assert.equal(docs.status, 200);
  assert.equal(docs.headers.get('cache-control'), 'private, no-store');
  for (const path of [teams, members])
    assert.equal((await call(member, 'GET', path)).status, 403);
  assert.equal(
    (await call(member, 'POST', teams, { name: 'Finance' })).status,
    403,
  );
  assert.equal(
    (await call(member, 'PATCH', route, { role: 'ADMIN' })).status,
    403,
  );
  assert.equal(
    (
      await call(admin, 'POST', 'workspaces/organizations', {
        name: 'Finance',
        administrator: 'fixture-admin',
      })
    ).status,
    403,
  );
  assert.equal(
    (await call(superAdmin, 'POST', teams, { name: '  ' })).status,
    400,
  );
  assert.deepEqual(
    await (
      await call(superAdmin, 'POST', teams, { name: ' Finance ' })
    ).json(),
    { name: 'Finance' },
  );
  assert.equal(
    (await call(superAdmin, 'POST', teams, { name: 'Finance' })).status,
    409,
  );
  const created = await call(superAdmin, 'POST', 'users', {
    ...account,
    team: 'Finance',
  });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).team, 'Finance');
  assert.equal(
    (await call(superAdmin, 'POST', 'users', account)).status,
    409,
  );
  assert.equal(
    (
      await call(superAdmin, 'POST', 'users', {
        ...account,
        username: 'unknown-team',
        team: 'missing',
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(admin, 'POST', 'users', {
        ...account,
        username: 'plain-account',
      })
    ).status,
    201,
  );
  const list = await call(superAdmin, 'GET', members);
  assert.equal(list.headers.get('cache-control'), 'no-store');
  const accounts = await list.json();
  assert.ok(
    accounts.some(
      ({ username, team }) =>
        username === 'new-account' && team === 'Finance',
    ),
  );
  assert.ok(accounts.every((row) => !('passwordHash' in row)));
  const edit = (changes) => call(superAdmin, 'PATCH', route, changes);
  for (const changes of [
    {},
    { role: null },
    { role: 'SUPER_ADMIN' },
    { superAdmin: true },
    { evaluationMaintainer: null },
  ])
    assert.equal((await edit(changes)).status, 400);
  assert.equal(
    (
      await edit({
        team: 'missing',
        role: 'ADMIN',
        evaluationMaintainer: true,
      })
    ).status,
    400,
  );
  const me = async () => (await call(member, 'GET', 'auth/me')).json();
  assert.equal((await me()).role, 'MEMBER');
  assert.equal((await me()).evaluationMaintainer, false);
  const updated = await edit({
    team: 'Finance',
    role: 'ADMIN',
    evaluationMaintainer: true,
  });
  assert.equal(updated.status, 200);
  const publicMember = await updated.json();
  assert.equal(publicMember.displayName, 'Fixture Member');
  assert.equal(publicMember.team, 'Finance');
  assert.equal((await me()).role, 'ADMIN');
  assert.equal((await call(member, 'GET', 'evaluation/files')).status, 200);
  assert.equal((await call(member, 'GET', teams)).status, 200);
  assert.equal((await call(member, 'GET', 'users')).status, 200);
  assert.equal((await edit({ role: 'MEMBER', team: null })).status, 200);
  const after = await me();
  assert.equal(after.team, null);
  assert.equal(after.role, 'MEMBER');
  assert.equal(after.evaluationMaintainer, true);
  assert.equal((await call(member, 'GET', 'users')).status, 403);
  assert.equal((await edit({ evaluationMaintainer: false })).status, 200);
  assert.equal((await call(member, 'GET', 'evaluation/files')).status, 403);
}

test(
  'fresh and upgraded schemas, API startup, and pipeline alert delivery',
  { timeout: 180000 },
  async (t) => {
    const { services } = JSON.parse(
      await docker(
        'compose',
        '-f',
        'deploy/docker-compose.yml',
        'config',
        '--no-interpolate',
        '--format',
        'json',
      ),
    );
    const { api } = createLocalSettings();
    const postgresBinds = services.postgres.volumes
      .filter(({ type }) => type === 'bind')
      .flatMap(({ source, target, read_only }) => [
        '-v',
        source + ':' + target + (read_only ? ':ro' : ''),
      ]);
    const db = await container(
      t,
      process.env.KNOWBASE_TEST_POSTGRES_IMAGE || services.postgres.image,
      5432,
      [
        '-e',
        'POSTGRES_USER=fixture',
        '-e',
        'POSTGRES_PASSWORD=' + api.POSTGRES_PASSWORD,
        '-v',
        join(root, 'deploy/postgres') + ':/schema:ro',
        ...postgresBinds,
      ],
    );
    const psql = (database, ...args) =>
      docker(
        'exec',
        db.name,
        'psql',
        '-XAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'fixture',
        '-d',
        database,
        ...args,
      );
    await waitFor(() =>
      docker(
        'exec',
        db.name,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'fixture',
      ),
    );
    const testTables = [
      'kh_vector_collection',
      'kh_vector_route',
      'kh_vector_generation',
      'kh_answer_request_budget',
      'kh_login_attempt_budget',
      'kh_answer_feedback',
      'kh_evaluation_draft',
      'kh_team',
      'kh_workspace',
      'kh_workspace_team',
      'kh_workspace_member',
    ];
    const catalog = (database) =>
      psql(
        database,
        '-c',
        `SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`,
      );
    const migration = (database) =>
      docker(
        'exec',
        '-e',
        'PGUSER=fixture',
        '-e',
        'PGDATABASE=' + database,
        db.name,
        'sh',
        '/schema/migrate.sh',
      );

    await t.test(
      'fresh install matches a repeatable upgrade and preserves existing rows',
      async () => {
        const fresh = (await catalog('fixture')).split('\n');
        for (const table of testTables)
          assert(fresh.includes(table), table);
        assert(!fresh.includes('kh_vector_shadow'));
        await psql('fixture', '-c', 'CREATE DATABASE upgrade');
        await psql(
          'upgrade',
          '-f',
          '/schema/init/001_document_schema.sql',
          '-f',
          '/schema/migrations/012_vector_backend.sql',
          '-f',
          '/schema/migrations/015_answer_feedback.sql',
        );
        await psql(
          'upgrade',
          '-c',
          `INSERT INTO kh_user (username, display_name, password_hash, role, team)
      VALUES ('legacy', 'Legacy user', 'fixture', 'ADMIN', 'Old Team');
      INSERT INTO kh_document (title, file_name, mime_type, file_size, storage_key, content_id, uploader_id, team)
      VALUES ('Legacy', 'legacy.txt', 'text/plain', 0, 'legacy', gen_random_uuid(), 'legacy', 'Document Team');
      INSERT INTO kh_answer_feedback
        (request_id, reporter_id, category, question, top_k, note, sources)
      SELECT gen_random_uuid(), id, 'answer_wrong', 'Legacy question', 3, 'Legacy feedback', '[]'
      FROM kh_user WHERE username = 'legacy'`,
        );
        await migration('upgrade');
        await psql(
          'upgrade',
          '-c',
          `INSERT INTO kh_answer_request_budget
      SELECT id, CURRENT_DATE, 5 FROM kh_user WHERE username = 'legacy'`,
        );
        await migration('upgrade');
        assert.deepEqual((await catalog('upgrade')).split('\n'), fresh);
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            'SELECT team FROM kh_workspace_member',
          ),
          'Old Team',
        );
        for (const table of ['kh_document', 'kh_answer_feedback'])
          assert.equal(
            await psql(
              'upgrade',
              '-c',
              `SELECT workspace_id FROM ${table}`,
            ),
            '00000000-0000-4000-8000-000000000001',
          );
        await psql('upgrade', '-c', 'DELETE FROM kh_workspace_member');
        await psql(
          'upgrade',
          '-f',
          '/schema/migrations/019_workspaces.sql',
        );
        await migration('upgrade');
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            'SELECT count(*) FROM kh_workspace_member',
          ),
          '0',
        );
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            'SELECT name FROM kh_team ORDER BY name',
          ),
          'Document Team\nOld Team',
        );
        for (const database of ['fixture', 'upgrade']) {
          assert.equal(
            await psql(
              database,
              '-c',
              `SELECT data_type FROM information_schema.columns
              WHERE table_name = 'kh_answer_feedback' AND column_name = 'regression_added_at'`,
            ),
            'timestamp with time zone',
          );
        }
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            "SELECT super_admin, evaluation_maintainer FROM kh_user WHERE username = 'legacy'",
          ),
          'f|f',
        );
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            'SELECT note FROM kh_answer_feedback WHERE regression_added_at IS NULL',
          ),
          'Legacy feedback',
        );
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            'SELECT requests FROM kh_answer_request_budget',
          ),
          '5',
        );
      },
    );

    await t.test(
      'duplicate migration numbers fail and invalid SQL rolls back the batch',
      async (subtest) => {
        const directory = await mkdtemp(
          join(tmpdir(), 'knowbase-migration-'),
        );
        subtest.after(() =>
          rm(directory, { recursive: true, force: true }),
        );
        await cp(join(root, 'deploy/postgres'), directory, {
          recursive: true,
        });
        await psql('fixture', '-c', 'CREATE DATABASE interrupted');
        await psql(
          'interrupted',
          '-f',
          '/schema/init/001_document_schema.sql',
        );
        const duplicate = join(directory, 'migrations/013_duplicate.sql');
        await writeFile(duplicate, 'SELECT 1;\n');
        const migrateCopy = async () => {
          await docker(
            'exec',
            db.name,
            'rm',
            '-rf',
            '/tmp/knowbase-migration',
          );
          await docker(
            'cp',
            directory,
            db.name + ':/tmp/knowbase-migration',
          );
          return docker(
            'exec',
            '-e',
            'PGUSER=fixture',
            '-e',
            'PGDATABASE=interrupted',
            db.name,
            'sh',
            '/tmp/knowbase-migration/migrate.sh',
          );
        };
        await assert.rejects(
          migrateCopy(),
          /Duplicate PostgreSQL migration version: 013/,
        );
        await rm(duplicate);
        await writeFile(
          join(directory, 'migrations/999_invalid.sql'),
          'SELECT missing_column;\n',
        );
        await assert.rejects(
          migrateCopy(),
          /column "missing_column" does not exist/,
        );
        assert.equal(
          await psql(
            'interrupted',
            '-c',
            "SELECT to_regclass('kh_answer_request_budget') IS NULL",
          ),
          't',
        );
      },
    );

    await t.test(
      'API starts with generated configuration and enforces quotas and evaluation RBAC',
      async (subtest) => {
        const mongo = await container(
          subtest,
          process.env.KNOWBASE_TEST_MONGO_IMAGE || services.mongodb.image,
          27017,
          [
            '-e',
            'MONGO_INITDB_ROOT_USERNAME=fixture',
            '-e',
            'MONGO_INITDB_ROOT_PASSWORD=' + api.POSTGRES_PASSWORD,
          ],
        );
        await waitFor(() =>
          docker(
            'exec',
            mongo.name,
            'mongosh',
            '--quiet',
            '--eval',
            'db.adminCommand({ ping: 1 }).ok',
          ),
        );
        const listener = createServer().listen(0, '127.0.0.1');
        await once(listener, 'listening');
        const port = String(listener.address().port);
        await new Promise((done) => listener.close(done));
        const env = parseEnv(renderApiEnv(api));
        const child = spawn(process.execPath, ['dist/src/main.js'], {
          cwd: apiDirectory,
          env: {
            ...env,
            PATH: process.env.PATH,
            PORT: port,
            POSTGRES_HOST: '127.0.0.1',
            POSTGRES_PORT: db.endpoint.split(':').at(-1),
            POSTGRES_DB: 'fixture',
            POSTGRES_USER: 'fixture',
            MONGODB_URI: `mongodb://fixture:${api.POSTGRES_PASSWORD}@${mongo.endpoint}/knowbase?authSource=admin`,
            INGESTION_ASYNC_ENABLED: 'false',
            OUTBOX_RELAY_ENABLED: 'false',
            PIPELINE_WORKERS_ENABLED: 'false',
            CHAT_MODEL_PROVIDER: 'ollama',
            ANSWER_DAILY_REQUESTS_PER_USER: '1',
          },
        });
        const exited = once(child, 'exit');
        subtest.after(async () => {
          child.kill('SIGTERM');
          await exited;
        });
        let logs = '';
        child.stdout.on('data', (chunk) => {
          logs += chunk.toString();
        });
        child.stderr.on('data', (chunk) => {
          logs += chunk.toString();
        });
        await waitFor(
          async () => {
            const response = await fetch(
              'http://127.0.0.1:' + port + '/api/v1/health',
              { signal: AbortSignal.timeout(1000) },
            );
            return response.ok && (await response.json()).status === 'ok';
          },
          () =>
            child.exitCode === null
              ? ''
              : 'API startup failed: ' +
                logs.replaceAll(api.POSTGRES_PASSWORD, '[redacted]'),
        );
        const username = 'fixture-member';
        const password = 'isolated test password';
        const passwordHash = await hash(password, 4);
        await psql(
          'fixture',
          '-c',
          `INSERT INTO kh_user (username, display_name, password_hash, role, super_admin)
          VALUES ('fixture-member', 'Fixture Member', '${passwordHash}', 'MEMBER', FALSE),
                 ('fixture-admin', 'Business Admin', '${passwordHash}', 'ADMIN', FALSE),
                 ('fixture-super', 'Super Admin', '${passwordHash}', 'ADMIN', FALSE);
          INSERT INTO kh_workspace_member (workspace_id, user_id, role)
          SELECT '00000000-0000-4000-8000-000000000001', id, role FROM kh_user WHERE username LIKE 'fixture-%';`,
        );
        await exec(
          process.execPath,
          ['scripts/bootstrap-admin.cjs', '--promote-existing'],
          {
            cwd: apiDirectory,
            env: {
              PATH: process.env.PATH,
              KNOWBASE_ADMIN_USERNAME: 'fixture-super',
              POSTGRES_HOST: '127.0.0.1',
              POSTGRES_PORT: db.endpoint.split(':').at(-1),
              POSTGRES_DB: 'fixture',
              POSTGRES_USER: 'fixture',
              POSTGRES_PASSWORD: api.POSTGRES_PASSWORD,
              POSTGRES_PASSWORD_FILE: '',
            },
          },
        );
        const request = (method, path, token, body) =>
          fetch('http://127.0.0.1:' + port + '/api/v1/' + path, {
            method,
            headers: {
              'content-type': 'application/json',
              ...(token ? { authorization: 'Bearer ' + token } : {}),
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          });
        const post = (path, body, token) =>
          request('POST', path, token, body);
        const login = await post('auth/login', { username, password });
        assert.equal(login.status, 201);
        const member = await login.json();
        const { accessToken } = member;
        const authenticate = async (username) => {
          const result = await post('auth/login', { username, password });
          assert.equal(result.status, 201);
          return result.json();
        };
        const admin = await authenticate('fixture-admin');
        const superAdmin = await authenticate('fixture-super');
        await subtest.test(
          'isolates evaluation grants and guards draft writes across sessions',
          () => verifyEvaluationAccess(request, member, admin, superAdmin),
        );
        await subtest.test(
          'restricts organization administration and applies member changes with the same token',
          () => verifyOrganization(request, member, admin, superAdmin),
        );
        await psql(
          'fixture',
          '-c',
          `INSERT INTO kh_answer_request_budget
          SELECT id, (now() AT TIME ZONE 'UTC')::date, 1 FROM kh_user WHERE username = 'fixture-member';`,
        );
        const answer = await post(
          'rag/answer',
          { question: 'Fixture question?', topK: 5 },
          accessToken,
        );
        assert.equal(answer.status, 429);
        assert.equal((await answer.json()).code, 'ANSWER_DAILY_LIMIT');
        await psql(
          'fixture',
          '-c',
          `UPDATE kh_login_attempt_budget SET attempts = 10
          WHERE user_id = (SELECT id FROM kh_user WHERE username = 'fixture-member');`,
        );
        const limited = await post('auth/login', { username, password });
        assert.equal(limited.status, 429);
        assert.equal((await limited.json()).code, 'LOGIN_RATE_LIMITED');
      },
    );

    const connection = `postgresql://fixture:${api.POSTGRES_PASSWORD}@${db.endpoint}/fixture`;
    const monitorEnv = { KNOWBASE_MONITOR_DATABASE_URL: connection };
    const runAlert = (env) =>
      exec(process.execPath, ['scripts/pipeline-alert.cjs'], {
        cwd: apiDirectory,
        env,
      });
    await t.test(
      'reports overdue tasks, dead letters and terminal parse failures, then clears',
      async (subtest) => {
        assert.deepEqual(await readAlerts(monitorEnv), []);
        await assert.rejects(
          readAlerts({ ...monitorEnv, PIPELINE_PARSE_ALERT_SECONDS: '0' }),
          /must be an integer/,
        );
        await psql(
          'fixture',
          '-c',
          `
      INSERT INTO kh_pipeline_outbox (id, event_id, routing_key, body, attempt, created_at, published_at) VALUES
        (gen_random_uuid(), 'relay', 'document.index', '{}', 0, now() - interval '6 minutes', NULL),
        (gen_random_uuid(), 'late', 'document.rag.rebuild', '{}', 0, now() - interval '6 minutes', now() - interval '6 minutes'),
        (gen_random_uuid(), 'retry', 'document.index', '{}', 0, now() - interval '6 minutes', now() - interval '6 minutes'),
        (gen_random_uuid(), 'retry', 'document.index', '{}', 1, now(), now()),
        (gen_random_uuid(), 'done', 'document.kg.rebuild', '{}', 0, now() - interval '6 minutes', now() - interval '6 minutes');
      INSERT INTO kh_pipeline_receipt (consumer, event_id, status, attempt, updated_at) VALUES
        ('knowbase.pipeline.search', 'dead-new', 'DEAD', 2, now()),
        ('knowbase.pipeline.rag', 'dead-old', 'DEAD', 2, now() - interval '16 minutes'),
        ('knowbase.pipeline.search', 'retry', 'RETRY', 0, now()),
        ('knowbase.pipeline.kg', 'done', 'COMPLETED', 0, now());
      INSERT INTO kh_document_parse_task (id, document_id, expected_version, expected_content_id,
        content_id, file_name, storage_key, parser_config, state, created_at, finished_at)
      SELECT gen_random_uuid(), gen_random_uuid(), 1, gen_random_uuid(), gen_random_uuid(),
        'test.pdf', 'fixture', 'fixture', state, now() - interval '31 minutes', finished_at
      FROM (VALUES
        ('running', NULL::timestamptz),
        ('failed', now() - interval '2 minutes'),
        ('failed', now() - interval '3 minutes'),
        ('failed', now() - interval '16 minutes'),
        ('completed', now()),
        ('canceled', now()),
        ('stale', now())
      ) AS fixtures(state, finished_at);
    `,
        );
        const alerts = await readAlerts(monitorEnv);
        assert.deepEqual(
          alerts.map(({ check_name, target }) => [check_name, target]),
          [
            ['dead_letter', 'knowbase.pipeline.search'],
            ['delivery', 'knowbase.pipeline.rag'],
            ['outbox', 'document.index'],
            ['parse', 'running'],
            ['parse_failed', 'failed'],
          ],
        );
        assert.equal(alerts[0].value, 1);
        assert(alerts[1].value >= 360);
        let status = 204;
        const received = [];
        const webhook = createServer(async (request, response) => {
          let body = '';
          for await (const chunk of request) body += chunk;
          received.push(JSON.parse(body));
          response.writeHead(status).end();
        });
        webhook.listen(0, '127.0.0.1');
        await once(webhook, 'listening');
        subtest.after(() => new Promise((done) => webhook.close(done)));
        const deliveryEnv = {
          ...monitorEnv,
          KNOWBASE_PIPELINE_ALERT_WEBHOOK_URL: `http://127.0.0.1:${webhook.address().port}`,
        };
        await assert.rejects(runAlert(deliveryEnv), { code: 1 });
        assert.equal(received[0].alerts.length, 5);
        assert.deepEqual(
          received[0].alerts.find(
            ({ check_name }) => check_name === 'parse_failed',
          ),
          { check_name: 'parse_failed', target: 'failed', value: 2 },
        );
        status = 503;
        await assert.rejects(runAlert(deliveryEnv), { code: 2 });
        status = 204;
        await assert.rejects(
          runAlert({ ...deliveryEnv, KNOWBASE_MONITOR_DATABASE_URL: '' }),
          { code: 2 },
        );
        assert.equal(
          received[2].alerts[0].check_name,
          'monitor_unavailable',
        );
        await psql(
          'fixture',
          '-c',
          "TRUNCATE kh_pipeline_receipt, kh_pipeline_outbox; DELETE FROM kh_document_parse_task WHERE state = 'running'",
        );
        await assert.rejects(runAlert(deliveryEnv), { code: 1 });
        assert.deepEqual(received[3].alerts, [
          { check_name: 'parse_failed', target: 'failed', value: 2 },
        ]);
        assert.deepEqual(
          JSON.parse(
            (
              await runAlert({
                ...deliveryEnv,
                PIPELINE_DEAD_ALERT_WINDOW_SECONDS: '60',
              })
            ).stdout,
          ).alerts,
          [],
        );
        assert.equal(received.length, 4);
      },
    );
  },
);
