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
      docker('exec', db.name, 'pg_isready', '-h', '127.0.0.1', '-U', 'fixture'),
    );
    const testTables = [
      'kh_vector_collection',
      'kh_vector_route',
      'kh_vector_generation',
      'kh_answer_request_budget',
      'kh_login_attempt_budget',
      'kh_answer_feedback',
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
        for (const table of testTables) assert(fresh.includes(table), table);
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
          `INSERT INTO kh_user (username, display_name, password_hash)
      VALUES ('legacy', 'Legacy user', 'fixture');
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
        const directory = await mkdtemp(join(tmpdir(), 'knowbase-migration-'));
        subtest.after(() => rm(directory, { recursive: true, force: true }));
        await cp(join(root, 'deploy/postgres'), directory, {
          recursive: true,
        });
        await psql('fixture', '-c', 'CREATE DATABASE interrupted');
        await psql('interrupted', '-f', '/schema/init/001_document_schema.sql');
        const duplicate = join(directory, 'migrations/013_duplicate.sql');
        await writeFile(duplicate, 'SELECT 1;\n');
        const migrateCopy = async () => {
          await docker('exec', db.name, 'rm', '-rf', '/tmp/knowbase-migration');
          await docker('cp', directory, db.name + ':/tmp/knowbase-migration');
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
      'API starts with generated configuration and enforces both PostgreSQL quotas',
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
          `INSERT INTO kh_user (username, display_name, password_hash)
          VALUES ('fixture-member', 'Fixture Member', '${passwordHash}');`,
        );
        const post = (path, body, token) =>
          fetch('http://127.0.0.1:' + port + '/api/v1/' + path, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(token ? { authorization: 'Bearer ' + token } : {}),
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          });
        const login = await post('auth/login', { username, password });
        assert.equal(login.status, 201);
        const { accessToken } = await login.json();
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
        assert.equal(received[2].alerts[0].check_name, 'monitor_unavailable');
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
