const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { LifecycleEnvironment } = require('./environment.cjs');
const {
  fingerprint,
  root,
  gitState,
} = require('../ingestion/complex-quality/trace.cjs');
const { remove } = require('./fixtures.cjs');

const output = path.resolve(
  process.env.LIFECYCLE_OUTPUT ||
    path.join(
      root,
      'reports/access-lifecycle',
      new Date().toISOString().replaceAll(':', '-'),
    ),
);
const env = new LifecycleEnvironment();
const ctx = { env, actors: {}, users: {} };
let report,
  expectedCases = 0;
const save = () =>
  writeFile(
    path.join(output, 'report.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
ctx.scenario = (name, work) => {
  expectedCases++;
  test(name, { timeout: 120000 }, async () => {
    const entry = { name, status: 'running' };
    report.cases.push(entry);
    try {
      entry.evidence = await work();
      entry.status = 'passed';
    } catch (error) {
      entry.status = 'failed';
      entry.error = error.message;
      throw error;
    } finally {
      try {
        const state = await env.command('stats');
        for (const id of state.waiting) await env.release(id);
        // A failed assertion must not leave an unrelated visible document in
        // the next case's constant-vector candidate pool.
        const remaining = await ctx.actors.admin(
          'GET',
          '/documents?pageSize=100',
        );
        for (const doc of remaining.items)
          await remove(ctx, doc, [], ctx.actors.admin);
      } catch (error) {
        entry.status = 'failed';
        entry.cleanupError = error.message;
        throw error;
      } finally {
        await save();
      }
    }
  });
};
before(
  async () => {
    if (!process.env.LIFECYCLE_OUTPUT)
      await mkdir(path.dirname(output), { recursive: true });
    await mkdir(output, { recursive: false });
    report = {
      schema: 'access-lifecycle-v1',
      createdAt: new Date().toISOString(),
      git: gitState(),
      source: await fingerprint(path.join(root, 'apps/api/src')),
      compiled: await fingerprint(path.join(root, 'apps/api/dist/src')),
      tools: await fingerprint(__dirname),
      scope:
        'Real JWT HTTP, native TXT parser, production services/workers and six isolated stores. Deterministic embeddings, nonempty graph and answer fixtures. Checks answer source revocation at its documented checkpoints.',
      configuration: {
        paidModelCalls: 0,
        models: 'in-process deterministic fixtures; external fetch forbidden',
        inFlight:
          'version-bound search and graph scope; answer source checks before generation and during final delivery',
      },
      cases: [],
    };
    await save();
    await env.start(output);
    for (const [name, team] of [
      ['allowed', 'other'],
      ['no-team', null],
    ])
      await env.source.query(
        "INSERT INTO kh_user(username,display_name,password_hash,role,team) SELECT $1,$1,password_hash,'MEMBER',$2 FROM kh_user WHERE username='acceptance-owner'",
        ['acceptance-' + name, team],
      );
    await env.source
      .query(`INSERT INTO kh_workspace_member (workspace_id, user_id, role, team)
      SELECT '00000000-0000-4000-8000-000000000001', id, role, team FROM kh_user
      WHERE username IN ('acceptance-allowed', 'acceptance-no-team')`);
    for (const name of [
      'admin',
      'owner',
      'reader',
      'outsider',
      'allowed',
      'no-team',
    ]) {
      ctx.actors[name] = await env.login(name);
      const [user] = await env.source.query(
        'SELECT id FROM kh_user WHERE username=$1',
        ['acceptance-' + name],
      );
      ctx.users[name] = user.id;
    }
  },
  { timeout: Math.max(180000, env.startupWaitSeconds * 1000 + 60000) },
);
after(
  async () => {
    try {
      if (env.api?.connected) {
        const state = await env.command('stats');
        assert.equal(state.outboundFetches, 0);
        report.outboundFetches = state.outboundFetches;
        report.answerRequests = state.traces.length;
        report.fixtureModelCalls = state.traces.reduce(
          (n, t) => n + t.models.length,
          0,
        );
        await writeFile(
          path.join(output, 'answer-traces.json'),
          JSON.stringify(state.traces, null, 2) + '\n',
        );
      }
      assert.equal(
        (await fingerprint(path.join(root, 'apps/api/src'))).sha256,
        report.source.sha256,
        'Business source changed during run',
      );
      assert.equal(
        (await fingerprint(path.join(root, 'apps/api/dist/src'))).sha256,
        report.compiled.sha256,
        'Compiled source changed during run',
      );
      assert.equal(
        (await fingerprint(__dirname)).sha256,
        report.tools.sha256,
        'Test tools changed during run',
      );
      report.fingerprintsVerified = true;
    } finally {
      try {
        await env.close();
        if (report)
          report.isolatedServicesRemoved =
            (await env.compose('ps', '-aq')).length === 0;
      } finally {
        if (report) {
          report.expectedCases = expectedCases;
          report.status =
            report.cases.every((x) => x.status === 'passed') &&
            report.isolatedServicesRemoved &&
            report.outboundFetches === 0 &&
            report.fingerprintsVerified === true
              ? report.cases.length === expectedCases
                ? 'passed'
                : 'partial'
              : 'failed';
          report.httpStatuses = env.events.reduce(
            (o, x) => ((o[x.status] = (o[x.status] || 0) + 1), o),
            {},
          );
          await save();
        }
      }
    }
  },
  { timeout: 120000 },
);
for (const suite of [
  'access-cases',
  'workspace-cases',
  'source-cases',
  'source-image-cases',
  'wiki-topic-cases',
  'lifecycle-cases',
  'release-cases',
  'github-sync-cases',
  'inflight-cases',
  'parent-context-cases',
  'parent-rebuild-cases',
])
  require('./' + suite + '.cjs').register(ctx);
