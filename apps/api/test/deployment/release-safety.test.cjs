const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { cp, mkdtemp, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { hash } = require('bcryptjs');
const { setTimeout: delay } = require('node:timers/promises');
const { parseEnv, promisify } = require('node:util');
const { DataSource } = require('typeorm');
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
  assert.equal((await put(superAdmin, grant, { enabled: 'true' })).status, 400);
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
  const baseline = await (await get(member, `${files}/baseline.json`)).json();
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
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
    const accepted = await attempts.find(({ ok }) => ok).json();
    assert.equal(accepted.revision, revision + 1);
    assert.deepEqual(await (await get(member, cases)).json(), accepted);
  }
  assert.equal((await put(superAdmin, grant, { enabled: false })).status, 200);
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
    await (await call(superAdmin, 'POST', teams, { name: ' Finance ' })).json(),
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
  assert.equal((await call(superAdmin, 'POST', 'users', account)).status, 409);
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
      ({ username, team }) => username === 'new-account' && team === 'Finance',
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
      docker('exec', db.name, 'pg_isready', '-h', '127.0.0.1', '-U', 'fixture'),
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
      'kh_wiki_page',
      'kh_wiki_revision',
      'kh_wiki_book',
      'kh_wiki_book_entry',
      'kh_wiki_ownership_transfer',
      'kh_wiki_source_review',
      'kh_wiki_review_schedule',
      'kh_document_release',
      'kh_github_markdown_source',
      'kh_github_markdown_file',
      'kh_workspace_answer_budget',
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
        await psql(
          'upgrade',
          '-f',
          '/schema/migrations/017_evaluation_access.sql',
          '-f',
          '/schema/migrations/018_organization_teams.sql',
          '-f',
          '/schema/migrations/019_workspaces.sql',
        );
        assert(
          !(await catalog('upgrade')).split('\n').includes('kh_wiki_page'),
        );
        const baseline = (
          await readdir(join(root, 'deploy/postgres/migrations'))
        )
          .filter((name) => /^(00[1-9]|01[0-9]|02[0-5])_.*\.sql$/.test(name))
          .filter((name) => name !== '011_vector_shadow.sql')
          .sort();
        await psql(
          'upgrade',
          ...baseline.flatMap((name) => ['-f', `/schema/migrations/${name}`]),
        );
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            "SELECT to_regclass('kh_document_release'), to_regclass('kh_github_markdown_source')",
          ),
          '|',
        );
        const original = await psql(
          'upgrade',
          '-c',
          'SELECT id, content_id, version, status FROM kh_document',
        );
        await psql(
          'upgrade',
          '-c',
          `INSERT INTO kh_wiki_page (id, author_id)
        SELECT '10000000-0000-4000-8000-000000000001', id FROM kh_user WHERE username = 'legacy';
      INSERT INTO kh_wiki_revision (page_id, revision, title, sections, published_at)
        VALUES ('10000000-0000-4000-8000-000000000001', 1, 'Legacy published page', '[]', CURRENT_TIMESTAMP);
      UPDATE kh_wiki_page SET published_revision = 1 WHERE id = '10000000-0000-4000-8000-000000000001'`,
        );
        await psql(
          'upgrade',
          '-c',
          `INSERT INTO kh_answer_request_budget
      SELECT id, CURRENT_DATE, 5 FROM kh_user WHERE username = 'legacy'`,
        );
        await migration('upgrade');
        await migration('upgrade');
        assert.deepEqual((await catalog('upgrade')).split('\n'), fresh);
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            'SELECT id, content_id, version, status, source_withdrawn FROM kh_document',
          ),
          `${original}|f`,
        );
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
              `SELECT confdeltype FROM pg_constraint
              WHERE conrelid = 'kh_wiki_page'::regclass AND conname = 'kh_wiki_page_author_id_fkey'`,
            ),
            'r',
          );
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
        assert.equal(
          await psql(
            'upgrade',
            '-c',
            `SELECT revision.title FROM kh_wiki_page page
          JOIN kh_wiki_revision revision ON revision.page_id = page.id AND revision.revision = page.published_revision
          WHERE NOT EXISTS (SELECT 1 FROM kh_wiki_book_entry entry WHERE entry.page_id = page.id)`,
          ),
          'Legacy published page',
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
      'reserves a shared workspace quota atomically and keeps other workspaces independent',
      async (subtest) => {
        const database = await new DataSource({
          type: 'postgres',
          url: `postgresql://fixture:${api.POSTGRES_PASSWORD}@${db.endpoint}/fixture`,
        }).initialize();
        subtest.after(() => database.destroy());
        const { ConfigService } = require('@nestjs/config');
        const {
          AnswerRequestBudgetService,
        } = require('../../dist/src/modules/answer/answer-request-budget.service.js');
        const budget = new AnswerRequestBudgetService(
          database,
          new ConfigService({
            ANSWER_DAILY_REQUESTS_PER_USER: '5',
            ANSWER_DAILY_REQUESTS_PER_WORKSPACE: '1',
          }),
        );
        const accounts =
          await database.query(`INSERT INTO kh_user(username, display_name, password_hash)
        VALUES ('quota-alpha', 'Quota Alpha', 'fixture'), ('quota-beta', 'Quota Beta', 'fixture') RETURNING id`);
        const [first, second] =
          await database.query(`INSERT INTO kh_workspace(name, kind)
        VALUES ('Quota First', 'ORGANIZATION'), ('Quota Second', 'ORGANIZATION') RETURNING id`);
        const attempts = await Promise.allSettled(
          accounts.map(({ id }) => budget.reserve(id, first.id)),
        );
        assert.equal(
          attempts.filter((result) => result.status === 'fulfilled').length,
          1,
        );
        const rejected = attempts.findIndex(
          (result) => result.status === 'rejected',
        );
        assert.equal(
          attempts[rejected].reason.getResponse().code,
          'WORKSPACE_ANSWER_DAILY_LIMIT',
        );
        const userId = accounts[rejected].id;
        assert.deepEqual(
          await database.query(
            'SELECT requests FROM kh_answer_request_budget WHERE user_id=$1',
            [userId],
          ),
          [],
        );
        await budget.reserve(userId, second.id);
        await database.query(
          "UPDATE kh_workspace_answer_budget SET window_day=(now() AT TIME ZONE 'UTC')::date-1 WHERE workspace_id=$1",
          [first.id],
        );
        await budget.reserve(userId, first.id);
        assert.deepEqual(
          await database.query(
            'SELECT requests FROM kh_workspace_answer_budget WHERE workspace_id IN ($1,$2) ORDER BY requests',
            [first.id, second.id],
          ),
          [{ requests: 1 }, { requests: 1 }],
        );
        await database.query('DELETE FROM kh_workspace WHERE id IN ($1,$2)', [
          first.id,
          second.id,
        ]);
        await database.query('DELETE FROM kh_user WHERE id=ANY($1::uuid[])', [
          accounts.map(({ id }) => id),
        ]);
      },
    );

    await t.test(
      'atomically replaces the Wiki publication without altering history',
      async (subtest) => {
        const database = await new DataSource({
          type: 'postgres',
          url: `postgresql://fixture:${api.POSTGRES_PASSWORD}@${db.endpoint}/fixture`,
        }).initialize();
        subtest.after(() => database.destroy());
        const {
          WikiPageStore,
        } = require('../../dist/src/modules/wiki/wiki-page.store.js');
        const [[{ id: author }], [{ id: reviewer }]] = await Promise.all(
          ['wiki-author', 'wiki-reviewer'].map((name) =>
            database.query(
              'INSERT INTO kh_user (username, display_name, password_hash) VALUES ($1, $1, $2) RETURNING id',
              [name, 'fixture'],
            ),
          ),
        );
        const store = new WikiPageStore(database);
        const draft = {
          title: 'Return workflow',
          sections: [
            {
              heading: 'Approval',
              text: 'A reviewer must approve a return.',
              citations: [
                {
                  documentId: randomUUID(),
                  reference: {
                    contentId: randomUUID(),
                    generation: randomUUID(),
                    version: 1,
                    chunkIndex: 0,
                  },
                },
              ],
            },
          ],
        };
        const inputSources = draft.sections[0].citations;
        await assert.rejects(
          store.insert(author, { ...draft, title: '' }, inputSources),
        );
        assert.deepEqual(
          await database.query(
            'SELECT id FROM kh_wiki_page WHERE author_id = $1',
            [author],
          ),
          [],
        );
        const { id } = await store.insert(author, draft, inputSources);
        assert.deepEqual(await store.find(id), {
          id,
          authorId: author,
          publishedAt: null,
          inputSources,
          revision: 1,
          latestRevision: 1,
          stateVersion: 1,
          draftRevision: 1,
          publishedRevision: null,
          restoredFrom: null,
          relatedPageIds: [],
          ...draft,
        });
        assert.deepEqual((await store.list(false, reviewer)).rows, []);
        assert.deepEqual(
          (await store.list(false, author)).rows.map((row) => row.id),
          [id],
        );
        const first = await store.findHead(id);
        const published = await Promise.all([
          store.publish(first, reviewer),
          store.publish(first, reviewer),
        ]);
        assert.equal(published.filter(Boolean).length, 1);
        assert.ok((await store.find(id)).publishedAt instanceof Date);
        assert.deepEqual(
          (await store.list(true, null)).rows.map((row) => row.id),
          [id],
        );
        const live = await store.findHead(id);
        assert.equal(live.stateVersion, 2);
        await assert.rejects(
          store.append(live, author, { ...draft, title: '' }, inputSources),
        );
        assert.deepEqual(await store.findHead(id), live);
        assert.equal(await store.findRevision(id, 2), undefined);
        const edits = await Promise.all([
          store.append(
            live,
            author,
            { ...draft, title: 'New title A' },
            inputSources,
          ),
          store.append(
            live,
            author,
            { ...draft, title: 'New title B' },
            inputSources,
          ),
        ]);
        assert.equal(edits.filter(Boolean).length, 1);
        const second = await store.find(id, 'draft');
        assert.equal(second.title, edits[0] ? 'New title A' : 'New title B');
        assert.equal((await store.find(id)).title, draft.title);
        assert.equal(await store.withdraw(live), false);
        assert.equal(await store.publish(second, reviewer), true);
        assert.equal((await store.find(id)).title, second.title);
        const current = await store.findHead(id);
        assert.equal(await store.withdraw(current), true);
        assert.equal(await store.find(id), undefined);
        assert.deepEqual((await store.list(true, null)).rows, []);
        const withdrawn = await store.findHead(id);
        const original = await store.findRevision(id, 1);
        assert.equal(
          await store.append(
            withdrawn,
            reviewer,
            original,
            original.inputSources,
            1,
          ),
          true,
        );
        assert.equal(
          await store.append(
            withdrawn,
            reviewer,
            original,
            original.inputSources,
            1,
          ),
          false,
        );
        const restored = await store.find(id, 'draft');
        assert.equal(restored.revision, 3);
        assert.equal(restored.title, original.title);
        assert.equal(restored.restoredFrom, 1);
        assert.deepEqual(restored.inputSources, inputSources);
        assert.equal(await store.find(id, 'published'), undefined);
        assert.deepEqual(
          (await store.listRevisions(restored)).rows.map((row) => row.revision),
          [3, 2, 1],
        );
        assert.deepEqual(
          (await store.listRevisions(restored, 2)).rows.map(
            (row) => row.revision,
          ),
          [1],
        );
        await assert.rejects(
          database.query('DELETE FROM kh_user WHERE id = $1', [author]),
          { code: '23503', constraint: 'kh_wiki_page_author_id_fkey' },
        );
        assert.deepEqual(await store.find(id, 'draft'), restored);
        await database.query('DELETE FROM kh_wiki_page WHERE id = $1', [id]);
        await database.query('DELETE FROM kh_user WHERE id = $1', [author]);
        assert.equal(await store.find(id), undefined);
        assert.equal(await store.findRevision(id, 1), undefined);
      },
    );

    await t.test(
      'keeps book structure atomic and independent of page versions and handoffs',
      async (subtest) => {
        const database = await new DataSource({
          type: 'postgres',
          url: `postgresql://fixture:${api.POSTGRES_PASSWORD}@${db.endpoint}/fixture`,
        }).initialize();
        subtest.after(() => database.destroy());
        const {
          WikiPageStore,
        } = require('../../dist/src/modules/wiki/wiki-page.store.js');
        const {
          WikiBookStore,
          WikiBookMembershipConflict,
        } = require('../../dist/src/modules/wiki/wiki-book.store.js');
        const {
          editWikiSections,
        } = require('../../dist/src/modules/wiki/wiki-section-order.js');
        const {
          WikiOwnershipStore,
        } = require('../../dist/src/modules/wiki/wiki-ownership.store.js');
        const pages = new WikiPageStore(database);
        const books = new WikiBookStore(database);
        const owners = new WikiOwnershipStore(database);
        const [author] =
          await database.query(`INSERT INTO kh_user (username, display_name, password_hash)
        VALUES ('wiki-books', 'Wiki books', 'fixture') RETURNING id`);
        const reimbursementSections = ['Receipts', 'Deadline'].map(
          (heading) => ({
            heading,
            text: `Rule for ${heading}`,
            citations: [
              {
                documentId: randomUUID(),
                reference: {
                  version: 1,
                  contentId: randomUUID(),
                  generation: randomUUID(),
                  chunkIndex: 0,
                },
              },
            ],
          }),
        );
        const snapshots = await Promise.all(
          ['Approval', 'Reimbursement', 'Correction', 'Independent'].map(
            async (title) => {
              const { id } = await pages.insert(author.id, {
                title,
                sections:
                  title === 'Reimbursement'
                    ? reimbursementSections
                    : [{ heading: 'Rule', text: title, citations: [] }],
              });
              assert.equal(
                await pages.publish(await pages.findHead(id), author.id),
                true,
              );
              return id;
            },
          ),
        );
        const [approval, reimbursement, correction, independent] = snapshots;
        const input = {
          title: 'Travel',
          description: 'Handbook',
          pageIds: [approval, reimbursement, correction],
        };
        const { id } = await books.create(input);
        assert.deepEqual((await books.find(id)).pageIds, input.pageIds);
        const searchCandidates = await pages.publications(input.pageIds);
        assert.deepEqual(
          await books.currentPublications(id, searchCandidates),
          new Set(input.pageIds),
        );
        assert.deepEqual(
          await books.currentPublications(
            id,
            searchCandidates.map((page) => ({
              ...page,
              revision: page.revision + 1,
            })),
          ),
          new Set(),
        );
        assert.equal((await books.containing(reimbursement)).id, id);
        assert.deepEqual(
          (await pages.publications(input.pageIds)).map((page) => page.id),
          input.pageIds,
        );
        assert.deepEqual(
          (await pages.list(true, null, undefined, true)).rows.map(
            (page) => page.id,
          ),
          [independent],
        );
        const attempts = [
          {
            ...input,
            pageIds: [correction, reimbursement, approval],
            structureVersion: 1,
          },
          {
            ...input,
            pageIds: [approval, correction, reimbursement],
            structureVersion: 1,
          },
        ];
        const results = await Promise.all(
          attempts.map((attempt) => books.update(id, attempt)),
        );
        assert.equal(results.filter(Boolean).length, 1);
        const before = await books.find(id);
        assert.equal(before.structureVersion, 2);
        assert.deepEqual(
          before.pageIds,
          attempts[results.findIndex(Boolean)].pageIds,
        );
        const other = await books.create({
          ...input,
          title: 'Other',
          pageIds: [independent],
        });
        await assert.rejects(
          books.update(id, {
            ...input,
            title: 'Uncommitted',
            pageIds: [approval, independent],
            structureVersion: 2,
          }),
          WikiBookMembershipConflict,
        );
        await assert.rejects(
          books.create({ ...input, title: 'Invalid', pageIds: [randomUUID()] }),
          WikiBookMembershipConflict,
        );
        assert.deepEqual(await books.find(id), before);
        assert.equal((await books.list()).rows.length, 2);
        assert.equal((await books.containing(independent)).id, other.id);
        const original = await pages.find(reimbursement, 'published');
        const sections = editWikiSections(
          original.sections,
          [2, 1].map((sectionId) => ({
            sectionId,
            heading: `Updated ${reimbursementSections[sectionId - 1].heading}`,
            text: reimbursementSections[sectionId - 1].text,
          })),
          original.latestRevision,
        );
        assert.equal(
          await pages.append(
            original,
            author.id,
            {
              title: 'Updated reimbursement',
              sections,
              relatedPageIds: [correction],
            },
            [],
          ),
          true,
        );
        assert.deepEqual(
          (await pages.find(reimbursement, 'published')).sections,
          reimbursementSections,
        );
        const revised = await pages.findHead(reimbursement);
        assert.equal(await pages.publish(revised, author.id), true);
        assert.equal(
          (await pages.publications([reimbursement]))[0].title,
          'Updated reimbursement',
        );
        const published = await pages.find(reimbursement, 'published');
        assert.deepEqual(published.relatedPageIds, [correction]);
        assert.deepEqual(published.sections, [
          {
            ...reimbursementSections[1],
            sectionId: 2,
            heading: 'Updated Deadline',
          },
          {
            ...reimbursementSections[0],
            sectionId: 1,
            heading: 'Updated Receipts',
          },
        ]);
        assert.deepEqual(
          await pages.findRevision(reimbursement, original.revision),
          {
            revision: original.revision,
            title: original.title,
            sections: reimbursementSections,
            publishedAt: original.publishedAt,
            restoredFrom: original.restoredFrom,
            inputSources: original.inputSources,
            relatedPageIds: original.relatedPageIds,
          },
        );
        assert.deepEqual(await books.find(id), before);
        await books.update(id, {
          ...input,
          structureVersion: 2,
          pageIds: [approval, correction],
        });
        assert.equal(await books.containing(reimbursement), undefined);
        assert.equal(
          (await pages.find(reimbursement, 'published')).title,
          'Updated reimbursement',
        );
        const [[recipient], [inactive]] = await Promise.all(
          ['incoming-owner', 'inactive-owner'].map((name) =>
            database.query(
              `INSERT INTO kh_user (username, display_name, password_hash, active)
               VALUES ($1, $1, 'fixture', $2) RETURNING id, username`,
              [name, name === 'incoming-owner'],
            ),
          ),
        );
        await database.query(
          `INSERT INTO kh_workspace_member (workspace_id, user_id)
          SELECT '00000000-0000-4000-8000-000000000001', member_id FROM unnest($1::uuid[]) member_id`,
          [[recipient.id, inactive.id]],
        );
        const prior = await pages.findHead(reimbursement);
        assert.deepEqual(
          await owners.transfer(
            reimbursement,
            prior.stateVersion,
            inactive.username,
            author.id,
          ),
          { status: 'ineligible' },
        );
        await assert.rejects(
          owners.transfer(
            reimbursement,
            prior.stateVersion,
            recipient.username,
            null,
          ),
          { code: '23502', column: 'operator_id' },
        );
        assert.deepEqual(await pages.findHead(reimbursement), prior);
        const expected = {
          status: 'transferred',
          stateVersion: prior.stateVersion + 1,
        };
        const transfers = await Promise.all(
          [0, 1].map(() =>
            owners.transfer(
              reimbursement,
              prior.stateVersion,
              recipient.username,
              author.id,
            ),
          ),
        );
        assert.deepEqual(
          transfers.find(({ status }) => status === 'transferred'),
          expected,
        );
        assert.deepEqual(
          transfers.find(({ status }) => status === 'stale'),
          { status: 'stale' },
        );
        assert.deepEqual(await pages.find(reimbursement, 'published'), {
          ...published,
          authorId: recipient.id,
          stateVersion: expected.stateVersion,
        });

        for (const pageId of [approval, correction, independent]) {
          const { stateVersion } = await pages.findHead(pageId);
          assert.equal(
            (
              await owners.transfer(
                pageId,
                stateVersion,
                recipient.username,
                author.id,
              )
            ).status,
            'transferred',
          );
        }
        await database.query('DELETE FROM kh_user WHERE id = $1', [author.id]);
        assert.deepEqual((await books.find(id)).pageIds, [
          approval,
          correction,
        ]);
        assert.deepEqual(await owners.find(reimbursement), {
          stateVersion: expected.stateVersion,
          username: recipient.username,
          displayName: recipient.username,
          active: true,
        });
        assert.deepEqual(
          await database.query(
            `SELECT state_version, previous_owner_id, next_owner_id, operator_id
           FROM kh_wiki_ownership_transfer WHERE page_id = $1`,
            [reimbursement],
          ),
          [
            {
              state_version: expected.stateVersion,
              previous_owner_id: author.id,
              next_owner_id: recipient.id,
              operator_id: author.id,
            },
          ],
        );
        await database.query(
          'DELETE FROM kh_workspace_member WHERE user_id = ANY($1::uuid[])',
          [[recipient.id, inactive.id]],
        );
      },
    );

    await t.test(
      'detects Wiki source changes without exposing revoked dependencies',
      async (subtest) => {
        const database = await new DataSource({
          type: 'postgres',
          url: `postgresql://fixture:${api.POSTGRES_PASSWORD}@${db.endpoint}/fixture`,
        }).initialize();
        subtest.after(() => database.destroy());
        const {
          WikiPageStore,
        } = require('../../dist/src/modules/wiki/wiki-page.store.js');
        const {
          WikiSourceReviewStore,
        } = require('../../dist/src/modules/wiki/wiki-source-review.store.js');
        const {
          WikiSourceReviewService,
        } = require('../../dist/src/modules/wiki/wiki-source-review.service.js');
        const {
          DocumentAccessService,
        } = require('../../dist/src/modules/authorization/document-access.service.js');
        const pages = new WikiPageStore(database);
        const tasks = new WikiSourceReviewStore(
          database,
          new DocumentAccessService(),
        );
        const reviews = new WikiSourceReviewService(tasks);
        const [owner] = await database.query(
          `INSERT INTO kh_user (username, display_name, password_hash)
         VALUES ('review-owner', 'Review owner', 'fixture') RETURNING id`,
        );
        Object.assign(owner, { team: 'ops', role: 'MEMBER' });
        const admin = { id: randomUUID(), team: null, role: 'ADMIN' };
        const [{ id: otherWorkspace }] = await database.query(
          `INSERT INTO kh_workspace (name, kind) VALUES ('Another review space', 'ORGANIZATION') RETURNING id`,
        );
        const switchedAdmin = {
          ...owner,
          role: 'ADMIN',
          workspace: { id: otherWorkspace },
        };
        const outsider = { ...owner, id: randomUUID() };
        const fixtureSource = async () => {
          const documentId = randomUUID();
          const reference = {
            version: 1,
            contentId: randomUUID(),
            generation: randomUUID(),
            chunkIndex: 0,
          };
          await database.query(
            `INSERT INTO kh_document (id, title, file_name, mime_type, storage_key, content_id, uploader_id, status, permissions, team)
           VALUES ($1::uuid, 'Sensitive source', 'fixture.md', 'text/markdown', $1::uuid::text, $2, $3, 'PUBLISHED',
             '{"visibility":"TEAM","teams":["ops"]}', 'ops')`,
            [documentId, reference.contentId, admin.id],
          );
          await database.query(
            `INSERT INTO kh_index_head (document_id, pipeline, generation, version) VALUES ($1, 'rag', $2, 1)`,
            [documentId, reference.generation],
          );
          return { documentId, reference };
        };
        const [cited, uncited] = await Promise.all([
          fixtureSource(),
          fixtureSource(),
        ]);
        const draft = {
          title: 'Sensitive Wiki title',
          sections: [
            { heading: 'Rule', text: 'Sensitive text', citations: [cited] },
          ],
        };
        const { id } = await pages.insert(owner.id, draft, [uncited, cited]);
        assert.equal(
          await pages.publish(await pages.findHead(id), owner.id),
          true,
        );
        const publication = await pages.findHead(id);
        assert.equal(
          await pages.append(publication, owner.id, draft, [uncited]),
          true,
        );
        const setVisibility = (visibility) =>
          database.query(
            `UPDATE kh_document SET permissions = jsonb_build_object('visibility', $2::text)
         WHERE id = $1`,
            [cited.documentId, visibility],
          );
        await setVisibility('PRIVATE');
        assert.deepEqual(
          (await reviews.list(admin)).items.filter(
            (item) => item.pageId === id,
          ),
          [],
        );
        const reindex = () =>
          database.query(
            `UPDATE kh_index_head SET generation = gen_random_uuid() WHERE document_id = $1`,
            [uncited.documentId],
          );
        await reindex();
        assert.deepEqual(await reviews.list(owner), { items: [], next: null });
        assert.deepEqual(await reviews.list(outsider), {
          items: [],
          next: null,
        });
        const hiddenTasks = (await reviews.list(admin)).items.filter(
          (item) => item.pageId === id,
        );
        assert.deepEqual(
          hiddenTasks.map(({ view, reasons }) => ({ view, reasons })),
          [
            { view: 'draft', reasons: ['index_changed'] },
            { view: 'published', reasons: ['index_changed'] },
          ],
        );
        await assert.rejects(reviews.acknowledge(id, hiddenTasks[0], owner), {
          status: 404,
        });
        await setVisibility('TEAM');
        const visibleTasks = (await reviews.list(owner)).items;
        assert.deepEqual(visibleTasks, hiddenTasks);
        assert.deepEqual(Object.keys(visibleTasks[0]).sort(), [
          'fingerprint',
          'pageId',
          'reasons',
          'revision',
          'view',
        ]);
        const before = await pages.findHead(id);
        await assert.rejects(
          tasks.acknowledge(
            { ...visibleTasks[0], stateVersion: before.stateVersion },
            null,
          ),
          { code: '23502' },
        );
        assert.deepEqual((await reviews.list(owner)).items, visibleTasks);
        assert.deepEqual(
          await Promise.all(
            [0, 1].map(() => reviews.acknowledge(id, visibleTasks[0], owner)),
          ),
          [{ status: 'acknowledged' }, { status: 'acknowledged' }],
        );
        assert.deepEqual((await reviews.list(owner)).items, [visibleTasks[1]]);
        assert.deepEqual(
          await database.query(
            'SELECT operator_id FROM kh_wiki_source_review WHERE page_id = $1',
            [id],
          ),
          [{ operator_id: owner.id }],
        );
        assert.deepEqual(await pages.findHead(id), before);
        await reindex();
        const latest = (await reviews.list(owner)).items;
        assert.equal(latest.length, 2);
        assert.notEqual(latest[0].fingerprint, visibleTasks[0].fingerprint);
        await assert.rejects(reviews.acknowledge(id, visibleTasks[0], owner), {
          status: 409,
        });

        await database.query(
          'UPDATE kh_document SET version = 2, content_id = gen_random_uuid() WHERE id = $1',
          [uncited.documentId],
        );
        const updated = (await reviews.list(owner)).items;
        assert.deepEqual(
          updated.map(({ reasons }) => reasons),
          [['revision_changed'], ['revision_changed']],
        );
        const otherPages = await Promise.all(
          Array.from({ length: 12 }, () =>
            pages.insert(owner.id, draft, [uncited]),
          ),
        );
        const first = await reviews.list(owner);
        const second = await reviews.list(owner, first.next);
        const visibleIds = new Set(
          [...first.items, ...second.items].map((item) => item.pageId),
        );
        assert.equal(first.items.length, 12);
        assert.equal(second.items.length, 2);
        assert.equal(second.next, null);
        assert.deepEqual(
          visibleIds,
          new Set([id, ...otherPages.map((entry) => entry.id)]),
        );
        await setVisibility('PRIVATE');
        assert.deepEqual(await reviews.list(owner), { items: [], next: null });
        await database.query(
          'UPDATE kh_document SET status = $2 WHERE id = $1',
          [cited.documentId, 'DRAFT'],
        );
        assert.deepEqual((await tasks.find(admin, id, 2)).reasons, [
          'revision_changed',
          'unpublished',
        ]);
        await database.query('DELETE FROM kh_document WHERE id = $1', [
          cited.documentId,
        ]);
        assert.deepEqual(await reviews.list(owner), { items: [], next: null });
        const removed = await tasks.find(admin, id, 2);
        assert.deepEqual(removed.reasons, ['deleted', 'revision_changed']);
        const {
          WikiBookStore,
        } = require('../../dist/src/modules/wiki/wiki-book.store.js');
        const {
          WikiRebuildService,
        } = require('../../dist/src/modules/wiki/wiki-rebuild.service.js');
        const books = new WikiBookStore(database);
        const book = await books.create({
          title: 'Review sample',
          description: '',
          pageIds: [id],
        });
        const newerSource = await fixtureSource();
        const newDraft = {
          title: 'Updated topic',
          sections: [
            {
              heading: 'New rule',
              text: 'New evidence',
              citations: [newerSource],
            },
          ],
        };
        const live = await pages.find(id, 'published');
        const oldDraft = await pages.findRevision(id, 2);
        const input = {
          title: newDraft.title,
          stateVersion: before.stateVersion,
          sources: [newerSource],
          replaceDraft: true,
        };
        const sources = {
          assertCurrent: async (_draft, _actor, dependencies) =>
            assert.deepEqual(dependencies, [newerSource]),
        };
        const service = new WikiRebuildService(
          pages,
          { compose: async () => ({ ...newDraft, title: '' }) },
          sources,
        );
        const signal = new AbortController().signal;
        await assert.rejects(service.rebuild(id, input, owner, signal), {
          code: '23514',
        });
        assert.deepEqual(await pages.findHead(id), before);
        assert.equal(await pages.findRevision(id, 3), undefined);

        const valid = new WikiRebuildService(
          pages,
          { compose: async () => newDraft },
          sources,
        );
        assert.deepEqual(await valid.rebuild(id, input, owner, signal), {
          id,
          status: 'draft',
        });
        const rebuilt = await pages.find(id, 'draft');
        assert.equal(rebuilt.revision, 3);
        assert.deepEqual(rebuilt.inputSources, [newerSource]);
        assert.deepEqual(rebuilt.sections, [
          { ...newDraft.sections[0], sectionId: 17 },
        ]);
        assert.deepEqual(await pages.find(id, 'published'), {
          ...live,
          stateVersion: before.stateVersion + 1,
          latestRevision: 3,
          draftRevision: 3,
        });
        assert.deepEqual(await pages.findRevision(id, 2), oldDraft);
        assert.deepEqual((await books.find(book.id)).pageIds, [id]);
        assert.notEqual(await tasks.find(admin, id, 1), undefined);
        assert.equal(await tasks.find(admin, id, 2), undefined);
        assert.equal(await tasks.find(admin, id, 3), undefined);
        assert.equal(await pages.publish(rebuilt, owner.id), true);
        assert.equal(await tasks.find(admin, id, 1), undefined);
        assert.equal((await pages.find(id, 'published')).revision, 3);

        const {
          WikiReviewScheduleStore,
        } = require('../../dist/src/modules/wiki/wiki-review-schedule.store.js');
        const {
          WikiReviewScheduleService,
          wikiReviewDay,
        } = require('../../dist/src/modules/wiki/wiki-review-schedule.service.js');
        const schedules = new WikiReviewScheduleStore(
          database,
          new DocumentAccessService(),
        );
        const accessChecks = {
          assertCurrent: async () => {},
          visibilityCheck: () => async () => true,
        };
        const planner = new WikiReviewScheduleService(
          schedules,
          pages,
          accessChecks,
        );
        const liveHead = await pages.findHead(id);
        const today = wikiReviewDay();
        const write = {
          stateVersion: liveHead.stateVersion,
          scheduleVersion: 0,
          dueOn: '9999-12-31',
        };
        assert.equal((await planner.save(id, write, owner)).scheduleVersion, 1);
        assert.deepEqual(await planner.reminder(owner), { due: false });
        const planned = await planner.save(
          id,
          { ...write, scheduleVersion: 1, dueOn: today },
          owner,
        );
        assert.equal(planned.dueOn, today);
        assert.deepEqual(await planner.reminder(outsider), { due: false });
        assert.deepEqual(await planner.reminder(owner), { due: true });
        assert.deepEqual(await planner.reminder(switchedAdmin), { due: false });
        assert.deepEqual((await planner.due(switchedAdmin)).items, []);
        await assert.rejects(planner.get(id, switchedAdmin), { status: 404 });
        await assert.rejects(
          planner.complete(
            id,
            { stateVersion: liveHead.stateVersion, scheduleVersion: 2 },
            switchedAdmin,
          ),
          { status: 404 },
        );
        assert.deepEqual(await reviews.list(switchedAdmin), {
          items: [],
          next: null,
        });
        assert.equal(await tasks.find(switchedAdmin, id, 3), undefined);
        assert.deepEqual((await planner.due(owner)).items, [
          { pageId: id, revision: 3, title: newDraft.title, dueOn: today },
        ]);
        await database.query(
          'UPDATE kh_document SET permissions = $2 WHERE id = $1',
          [newerSource.documentId, { visibility: 'PRIVATE' }],
        );
        assert.deepEqual(await planner.reminder(owner), { due: false });
        assert.deepEqual(await planner.reminder(admin), { due: true });
        await database.query(
          'UPDATE kh_document SET permissions = $2 WHERE id = $1',
          [newerSource.documentId, { visibility: 'TEAM' }],
        );
        await assert.rejects(
          schedules.change(id, liveHead.stateVersion, 2, { reviewedBy: null }),
          { code: '23514' },
        );
        assert.deepEqual(await schedules.find(id), planned);
        const completions = await Promise.allSettled(
          Array.from({ length: 2 }, () =>
            planner.complete(
              id,
              {
                stateVersion: liveHead.stateVersion,
                scheduleVersion: 2,
              },
              owner,
            ),
          ),
        );
        assert.equal(
          completions.filter(({ status }) => status === 'fulfilled').length,
          1,
        );
        assert.equal(
          completions.find(({ status }) => status === 'rejected').reason.status,
          409,
        );
        const completed = await schedules.find(id);
        assert.deepEqual(completed, {
          dueOn: null,
          scheduleVersion: 3,
          reviewedRevision: 3,
          reviewedAt: completed.reviewedAt,
        });
        assert.ok(completed.reviewedAt instanceof Date);
        assert.deepEqual(await pages.findHead(id), liveHead);
        assert.deepEqual(await planner.reminder(owner), { due: false });
        await planner.save(
          id,
          { ...write, scheduleVersion: 3, dueOn: today },
          owner,
        );
        assert.equal(await pages.withdraw(liveHead), true);
        assert.deepEqual(await planner.reminder(owner), { due: false });
        assert.equal(
          await schedules.change(id, liveHead.stateVersion, 4, {
            reviewedBy: owner.id,
          }),
          undefined,
        );
        assert.equal((await schedules.find(id)).dueOn, today);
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
        const request = (method, path, token, body, workspace) =>
          fetch('http://127.0.0.1:' + port + '/api/v1/' + path, {
            method,
            headers: {
              'content-type': 'application/json',
              ...(token ? { authorization: 'Bearer ' + token } : {}),
              ...(workspace ? { 'X-Workspace-Id': workspace } : {}),
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          });
        const post = (path, body, token) => request('POST', path, token, body);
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
          'isolates Wiki operations for the same administrator in two workspaces',
          async () => {
            const homeSpace = randomUUID();
            const otherSpace = randomUUID();
            const pageId = randomUUID();
            const unfiledPageId = randomUUID();
            const privateSource = randomUUID();
            const missingReference = {
              version: 1,
              contentId: randomUUID(),
              generation: randomUUID(),
              chunkIndex: 0,
            };
            const token = admin.accessToken;
            await psql(
              'fixture',
              '-c',
              `
            INSERT INTO kh_workspace (id, name, kind)
              VALUES ('${homeSpace}', 'Home Wiki space', 'ORGANIZATION'), ('${otherSpace}', 'Separate Wiki space', 'ORGANIZATION');
            INSERT INTO kh_workspace_member (workspace_id, user_id, role)
              VALUES ('${homeSpace}', '${admin.user.id}', 'ADMIN'), ('${otherSpace}', '${admin.user.id}', 'ADMIN');
            INSERT INTO kh_user (username, display_name, password_hash) VALUES ('other-wiki-user', 'Other only', 'fixture');
            INSERT INTO kh_workspace_member (workspace_id, user_id)
              SELECT '${otherSpace}', id FROM kh_user WHERE username = 'other-wiki-user';
            INSERT INTO kh_wiki_page (id, author_id, workspace_id, latest_revision, state_version)
              VALUES ('${pageId}', '${admin.user.id}', '${homeSpace}', 2, 2);
            INSERT INTO kh_wiki_page (id, author_id, workspace_id) VALUES ('${unfiledPageId}', '${admin.user.id}', '${homeSpace}');
            INSERT INTO kh_wiki_revision (page_id, revision, title, sections, input_sources)
              VALUES ('${pageId}', 1, 'Workspace handbook phrase', '[]', '[]'),
              ('${pageId}', 2, 'Private stale draft', '[]', '${JSON.stringify([{ documentId: privateSource, reference: missingReference }])}');
            UPDATE kh_wiki_page SET published_revision = 1, draft_revision = 2 WHERE id = '${pageId}';
          `,
            );
            const call = (workspace, method, path, body) =>
              request(method, `wiki/${path}`, token, body, workspace);
            const create = await call(homeSpace, 'POST', 'books', {
              title: 'Workspace book',
              description: '',
              pageIds: [pageId],
            });
            assert.equal(create.status, 201);
            const { id: bookId } = await create.json();
            const searchPath = `books/${bookId}/search?q=handbook`;
            const pagePath = `pages/${pageId}`;
            assert.equal(
              (await call(homeSpace, 'GET', pagePath)).status,
              200,
            );
            assert.equal(
              (await (await call(homeSpace, 'GET', searchPath)).json())
                .items[0].pageId,
              pageId,
            );
            const sourceReviews = await call(homeSpace, 'GET', 'source-reviews');
            assert.equal(sourceReviews.status, 200);
            const { items, next } = await sourceReviews.json();
            assert.deepEqual(
              items.map(({ pageId, revision, reasons }) => ({
                pageId,
                revision,
                reasons,
              })),
              [{ pageId, revision: 2, reasons: ['deleted'] }],
            );
            assert.equal(next, null);
            for (const path of [
              pagePath,
              `${pagePath}/versions`,
              `${pagePath}/versions/1`,
              `${pagePath}/rebuild`,
              `${pagePath}/ownership`,
              `books/${bookId}`,
              `books/${bookId}/manage`,
              `review-schedules/${pageId}`,
            ])
              assert.equal(
                (await call(otherSpace, 'GET', path)).status,
                404,
                path,
              );
            for (const [path, expected] of [
              [searchPath, { items: [] }],
              ['books/manage', { items: [], next: null }],
              ['pages', { items: [], next: null }],
              [`books/containing/${pageId}`, { book: null }],
              ['source-reviews', { items: [], next: null }],
              ['review-schedules/reminder', { due: false }],
            ])
              assert.deepEqual(
                await (await call(otherSpace, 'GET', path)).json(),
                expected,
                path,
              );
            assert.equal(
              (
                await call(otherSpace, 'POST', `${pagePath}/withdraw`, {
                  stateVersion: 2,
                })
              ).status,
              404,
            );
            assert.equal(
              (
                await call(otherSpace, 'POST', `${pagePath}/ownership`, {
                  stateVersion: 2,
                  username: 'other-wiki-user',
                })
              ).status,
              404,
            );
            assert.equal(
              (
                await call(homeSpace, 'POST', `${pagePath}/ownership`, {
                  stateVersion: 2,
                  username: 'other-wiki-user',
                })
              ).status,
              400,
            );
            assert.equal(
              (
                await call(otherSpace, 'POST', 'books', {
                  title: 'Mixed book',
                  description: '',
                  pageIds: [pageId],
                })
              ).status,
              404,
            );
            const foreignBook = await call(otherSpace, 'POST', 'books', {
              title: 'Other book',
              description: '',
              pageIds: [],
            });
            assert.equal(foreignBook.status, 201);
            const { id: otherBookId } = await foreignBook.json();
            await assert.rejects(
              psql(
                'fixture',
                '-c',
                `INSERT INTO kh_wiki_book_entry (workspace_id, book_id, page_id, position)
            VALUES ('${otherSpace}', '${otherBookId}', '${unfiledPageId}', 1)`,
              ),
              /foreign key constraint/,
            );
          },
        );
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
