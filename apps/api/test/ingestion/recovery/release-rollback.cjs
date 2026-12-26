const assert = require('node:assert/strict');
const { access } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { compileSnapshot } = require('../release/snapshot.cjs');
const {
  rollbackBlockers,
  rollbackSnapshot,
} = require('../release/rollback-gate.cjs');
const { active } = require('../release/workflow.cjs');
const { context, validate } = require('./scenario.cjs');
const { readWiki, wikiDigests } = require('./wiki-scenario.cjs');

async function prepareRollback(revision, directory) {
  const artifact = await compileSnapshot(revision, directory);
  const dist = dirname(artifact.entrypoint);
  const nested = join(dist, 'src');
  const build = await access(join(nested, 'app.module.js')).then(
    () => nested,
    () => dist,
  );
  await access(join(build, 'app.module.js'));
  return { ...artifact, build };
}

async function releaseRollback(env, artifact, data, wiki) {
  const original = { ...env.applicationOptions.env };
  const wikiState = await wikiDigests(env);
  const heads = await active(env, data.published.id, data.published.version);
  const restart = async (build) => {
    await env.stopApplication();
    assert.deepEqual(rollbackBlockers(await rollbackSnapshot(env)), []);
    Object.assign(env.applicationOptions.env, original, {
      RECOVERY_REBUILD_VECTOR: 'false',
      RECOVERY_KEEP_VECTOR_ROUTE: 'true',
      RECOVERY_TEST_API_BUILD: build ?? '',
      ...(build
        ? {
            PIPELINE_WORKERS_ENABLED: 'false',
            OUTBOX_RELAY_ENABLED: 'false',
            INGESTION_ASYNC_ENABLED: 'false',
          }
        : {}),
    });
    await env.launchForVerification();
    const ctx = await context(env);
    await validate(ctx, data);
    assert.deepEqual(await readWiki(ctx, wiki.fixture), wiki.before);
    assert.deepEqual(await wikiDigests(env), wikiState);
    assert.deepEqual(
      await active(env, data.published.id, data.published.version),
      heads,
    );
    assert.equal((await env.command('stats')).outboundFetches, 0);
  };
  await restart(artifact.build);
  const old = await fetch(env.baseUrl + '/api/v1/health/release', {
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(old.status, 404);
  await restart();
  const candidate = await fetch(env.baseUrl + '/api/v1/health/release', {
    signal: AbortSignal.timeout(3000),
  });
  assert.ok([200, 503].includes(candidate.status));
  return {
    revision: artifact.revision,
    source: artifact.source,
    compiled: artifact.compiled,
    dependencies: artifact.dependencies,
    oldApiReadsRestoredData: true,
    rollForwardReadsUnchangedData: true,
  };
}

module.exports = { prepareRollback, releaseRollback };
