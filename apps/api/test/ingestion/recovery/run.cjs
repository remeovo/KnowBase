const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdir, rename, writeFile, readFile } = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const {
  LifecycleEnvironment,
  eventually,
} = require('../../access-lifecycle/environment.cjs');
const { active } = require('../release/workflow.cjs');
const {
  rollbackBlockers,
  rollbackSnapshot,
} = require('../release/rollback-gate.cjs');
const { root, gitState, fingerprint } = require('../complex-quality/trace.cjs');
const { backup, verify, restore } = require('./archive.cjs');
const { context, seed, snapshot, validate, replay } = require('./scenario.cjs');
const { prepareRollback, releaseRollback } = require('./release-rollback.cjs');
const {
  backupGraph,
  verifyGraph,
  restoreGraph,
} = require('./graph-archive.cjs');
const {
  backupWikiIndex,
  verifyWikiIndex,
  restoreWikiIndex,
} = require('./wiki-index.cjs');
const {
  seedWiki,
  wikiDigests,
  readWiki,
  verifyWikiGenerationChange,
} = require('./wiki-scenario.cjs');

class RecoveryEnvironment extends LifecycleEnvironment {
  constructor(withWiki, full) {
    super();
    if (withWiki)
      this.composeFiles.push('docker-compose.wiki-recovery-test.yml');
    if (full) {
      if (!this.composeFiles.includes('docker-compose.milvus.yml'))
        this.composeFiles.push('docker-compose.milvus.yml');
      this.composeFiles.push('docker-compose.full-recovery-test.yml');
      this.applicationEnvironment.RAG_VECTOR_BACKEND = 'milvus';
      this.applicationEnvironment.LIFECYCLE_MANAGED_VECTOR = 'true';
      this.applicationEnvironment.ANSWER_DAILY_REQUESTS_PER_WORKSPACE = '120';
    }
  }
}

class RecoveryTarget extends RecoveryEnvironment {
  async launchApplication() {}
  async launchForVerification() {
    await super.launchApplication();
  }
}

function modelSpace(env) {
  const settings = env.applicationOptions.env;
  return Object.fromEntries(
    [
      'EMBEDDING_PROVIDER',
      'OLLAMA_EMBEDDING_MODEL',
      'EMBEDDING_MODEL_REVISION',
      'RAG_EMBEDDING_DIMENSIONS',
      'OLLAMA_KG_MODEL',
      'OLLAMA_KG_MODEL_REVISION',
      'RAG_CHUNK_SIZE',
      'RAG_CHUNK_OVERLAP',
    ].map((key) => [key, settings[key]]),
  );
}

async function imageVersions(env) {
  const ids = (await env.compose('ps', '-q')).split('\n');
  const containers = JSON.parse(
    execFileSync('docker', ['inspect', ...ids], { encoding: 'utf8' }),
  );
  return Object.fromEntries(
    containers.map((c) => [
      c.Config.Labels['com.docker.compose.service'],
      { tag: c.Config.Image, id: c.Image },
    ]),
  );
}

async function drain(env) {
  await eventually(
    async () => {
      const state = await rollbackSnapshot(env);
      return rollbackBlockers({ ...state, queueConsumers: 0 }).length === 0;
    },
    'jobs and queues drained',
    45000,
  );
}

async function offline(env) {
  await assert.rejects(
    fetch(env.baseUrl + '/api/v1/health', {
      signal: AbortSignal.timeout(1000),
    }),
  );
  assert.equal(env.api, undefined);
}

async function rejectionCases(env, directory, manifest, full) {
  const model = modelSpace(env);
  await assert.rejects(
    verify(directory, {
      ...model,
      EMBEDDING_MODEL_REVISION: 'fixture-mismatch',
    }),
    /Model space mismatch/,
  );
  await offline(env);
  const file = path.join(directory, manifest.objects[0].sha256 + '.object');
  const missing = file + '.missing';
  await rename(file, missing);
  try {
    await assert.rejects(verify(directory, model), { code: 'ENOENT' });
    await offline(env);
  } finally {
    await rename(missing, file);
  }
  const dump = path.join(directory, manifest.archives[0].file);
  const original = await readFile(dump);
  try {
    await writeFile(dump, Buffer.from('corrupted archive'));
    await assert.rejects(verify(directory, model), /Backup checksum mismatch/);
    await offline(env);
  } finally {
    await writeFile(dump, original);
  }
  const rejections = [
    'model-space-mismatch',
    'missing-object',
    'corrupt-postgresql-archive',
  ];
  if (manifest.wikiIndex) {
    const archive = await verifyWikiIndex(directory, manifest.wikiIndex, full);
    const intact = await readFile(archive);
    try {
      await writeFile(archive, 'corrupted Wiki index snapshot');
      await assert.rejects(
        verifyWikiIndex(directory, manifest.wikiIndex, full),
        /Wiki index backup checksum mismatch/,
      );
      await offline(env);
    } finally {
      await writeFile(archive, intact);
    }
    rejections.push('corrupt-wiki-index-archive');
  }
  if (full) {
    const archive = await verifyGraph(directory, manifest.graphArchive);
    const intact = await readFile(archive);
    try {
      await writeFile(archive, 'corrupted Neo4j dump');
      await assert.rejects(
        verifyGraph(directory, manifest.graphArchive),
        /Neo4j backup checksum mismatch/,
      );
      await offline(env);
    } finally {
      await writeFile(archive, intact);
    }
    rejections.push('corrupt-neo4j-archive');
  }
  return rejections;
}

async function cleanup(env) {
  await env.close();
  const label = 'label=com.docker.compose.project=' + env.project;
  for (const args of [
    ['ps', '-aq'],
    ['volume', 'ls', '-q'],
    ['network', 'ls', '-q'],
  ]) {
    assert.equal(
      execFileSync('docker', [...args, '--filter', label], {
        encoding: 'utf8',
      }).trim(),
      '',
    );
  }
}

async function verifyRollback(ctx, data, fixture, wikiBefore) {
  const admin = ctx.actors.admin;
  const initial = await admin('GET', '/vector-backend');
  assert.equal(initial.backend, 'milvus');
  for (const backend of ['elasticsearch', 'milvus']) {
    await admin(
      'POST',
      '/vector-backend/switch',
      { backend, collection: initial.name },
      201,
    );
    assert.equal((await admin('GET', '/vector-backend')).backend, backend);
    await validate(ctx, data);
    assert.deepEqual(await readWiki(ctx, fixture), wikiBefore);
  }
  return ['milvus', 'elasticsearch', 'milvus'];
}

async function run(withWiki, full) {
  const output = path.join(
    root,
    'reports/ingestion-recovery',
    new Date().toISOString().replaceAll(':', '-'),
  );
  await mkdir(output, { recursive: true });
  const sourceDir = path.join(output, 'source');
  const targetDir = path.join(output, 'target');
  const directory = path.join(output, 'backup');
  for (const folder of [sourceDir, targetDir, directory]) await mkdir(folder);
  const report = {
    git: gitState(),
    tools: await fingerprint(__dirname),
    compiled: await fingerprint(path.join(root, 'apps/api/dist/src')),
    paidModelCalls: 0,
    status: 'running',
  };
  const save = () =>
    writeFile(
      path.join(output, 'report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
  const progress = async (stage) => {
    report.stage = stage;
    console.log(stage);
    await save();
  };
  const source = new RecoveryEnvironment(withWiki, full);
  try {
    let rollback;
    if (full) {
      await progress('Compile the pinned previous API in isolation');
      rollback = await prepareRollback(
        process.env.RECOVERY_TEST_ROLLBACK_REVISION ??
          '8b3ff61c886d654f9328ddc7553969230c23b0e7',
        path.join(output, 'rollback-code'),
      );
    }
    let manifest, data, before, wiki;
    try {
      await progress('Start source and seed fixtures');
      await source.start(sourceDir);
      const ctx = await context(source);
      data = await seed(ctx);
      if (full) await validate(ctx, data);
      if (withWiki) {
        await progress(
          'Seed and read a permission-scoped Wiki before the checkpoint',
        );
        const fixture = await seedWiki(ctx);
        wiki = { fixture, before: await readWiki(ctx, fixture) };
      }
      await progress('Stop ingress and consumers at the checkpoint');
      await drain(source);
      assert.equal((await source.command('stats')).outboundFetches, 0);
      await source.stopApplication();
      report.checkpoint = await rollbackSnapshot(source);
      assert.deepEqual(rollbackBlockers(report.checkpoint), []);
      const checkpointAt = new Date().toISOString();
      const start = performance.now();
      before = await snapshot(source);
      const wikiIndex = withWiki
        ? await backupWikiIndex(source, directory, full)
        : undefined;
      const wikiState = withWiki ? await wikiDigests(source) : undefined;
      const versions = await imageVersions(source);
      const graphArchive = full
        ? await backupGraph(source, directory)
        : undefined;
      manifest = await backup(source, directory, {
        checkpointAt,
        git: report.git,
        versions,
        modelSpace: modelSpace(source),
        indexes: {
          elasticsearch: full
            ? 'restore both indexes'
            : withWiki
              ? 'restore chunks; rebuild document index'
              : 'rebuild',
          neo4j: full ? 'restore native dump' : 'rebuild',
          ...(full ? { milvus: 'rebuild from verified ES vectors' } : {}),
          queues: 'start empty',
        },
        businessDigests: before,
        priorHeads: data.heads,
        ...(withWiki ? { wikiIndex, wikiState } : {}),
        ...(full ? { graphArchive } : {}),
      });
      report.backupMs = Math.round(performance.now() - start);
    } finally {
      await cleanup(source);
      report.sourceRemoved = true;
    }

    const target = new RecoveryTarget(withWiki, full);
    try {
      const start = performance.now();
      await progress('Start independent target with HTTP offline');
      await target.start(targetDir);
      assert.notEqual(target.project, source.project);
      assert.deepEqual(await imageVersions(target), manifest.versions);
      for (const index of ['acceptance_documents', 'acceptance_chunks'])
        assert.equal(await target.elastic.indices.exists({ index }), false);
      const graph = target.graph.session();
      try {
        assert.equal(
          (await graph.run('MATCH (n) RETURN count(n) AS count')).records[0]
            .get('count')
            .toNumber(),
          0,
        );
      } finally {
        await graph.close();
      }
      await offline(target);
      const verified = await verify(directory, modelSpace(target));
      const wikiArchive = withWiki
        ? await verifyWikiIndex(directory, verified.wikiIndex, full)
        : undefined;
      const graphArchive = full
        ? await verifyGraph(directory, verified.graphArchive)
        : undefined;
      await progress('Restore PostgreSQL, MongoDB and objects');
      await restore(target, directory, verified);
      assert.deepEqual(await snapshot(target), before);
      if (withWiki) {
        assert.deepEqual(await wikiDigests(target), verified.wikiState);
        await progress(
          'Restore the exact Wiki evidence generation with HTTP offline',
        );
        await restoreWikiIndex(target, wikiArchive, full);
        await offline(target);
      }
      if (full) {
        await progress(
          'Restore Neo4j and recover Milvus from ES before serving HTTP',
        );
        await restoreGraph(target, graphArchive);
        await offline(target);
        target.applicationOptions.env.RECOVERY_REBUILD_VECTOR = 'true';
      }
      report.rpoSeconds = 0;

      await progress(
        full
          ? 'Read restored contents and verify authorization'
          : 'Rebuild indexes and verify authorization within the target',
      );
      target.password = source.password;
      await target.launchForVerification();
      const ctx = await context(target);
      const { published } = data;
      if (!full)
        await ctx.actors.admin(
          'POST',
          '/documents/' + published.id + '/rebuild-indexes',
          {},
          202,
        );
      let heads = await active(target, published.id, published.version);
      if (full) {
        assert.deepEqual(heads, data.heads);
        const { modelCounters } = await target.command('stats');
        assert.deepEqual(modelCounters, {
          embeddedTexts: 0,
          graphExtractions: 0,
        });
        report.restoredIndexesWithoutModels = true;
      } else
        await eventually(
          async () => {
            heads = await active(target, published.id, published.version);
            return heads.every(
              (head) =>
                data.heads.find((old) => old.pipeline === head.pipeline)
                  .generation !== head.generation,
            );
          },
          'new search, RAG and KG generations',
          45000,
        );
      report.generations = { before: data.heads, after: heads };
      await validate(ctx, data);
      if (wiki) {
        assert.deepEqual(await readWiki(ctx, wiki.fixture), wiki.before);
        report.wiki = {
          versions: 'identical',
          bookOrder: 'identical',
          sourceExcerpt: 'identical',
          roles: 'verified',
          reviewSchedule: 'identical',
        };
      }
      report.rtoMs = Math.round(performance.now() - start);
      assert.ok(report.rtoMs <= 1800000);
      assert.equal((await target.command('stats')).outboundFetches, 0);
      report.completedBatchId = data.batch.planId;
      if (full) {
        await progress(
          'Verify the ES rollback and return to Milvus through the application',
        );
        report.vectorRollback = await verifyRollback(
          ctx,
          data,
          wiki.fixture,
          wiki.before,
        );
        await progress(
          'Roll the API back and forward without reverting data or schema',
        );
        report.applicationRollback = await releaseRollback(
          target,
          rollback,
          data,
          wiki,
        );
      }

      await progress('Replay old and duplicate deliveries');
      report.replay = await replay(ctx, data, heads);
      await drain(target);
      await validate(ctx, data);
      if (wiki) {
        await progress(
          'Verify replays preserve the Wiki and an evidence rebuild fails closed',
        );
        assert.deepEqual(await readWiki(ctx, wiki.fixture), wiki.before);
        report.wiki.changedGeneration = await verifyWikiGenerationChange(
          ctx,
          wiki.fixture,
        );
        await drain(target);
      }
      assert.equal((await target.command('stats')).outboundFetches, 0);
    } finally {
      await cleanup(target);
      report.targetRemoved = true;
    }

    const rejected = new RecoveryTarget(withWiki, full);
    try {
      await progress('Check rejection cases with target HTTP offline');
      await rejected.start(targetDir + '/..');
      report.rejections = await rejectionCases(
        rejected,
        directory,
        manifest,
        full,
      );
    } finally {
      await cleanup(rejected);
      report.rejectionTargetRemoved = true;
    }
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack;
    throw error;
  } finally {
    await save();
    console.log(output);
  }
}

const args = process.argv.slice(2);
assert.ok(
  args.length === 0 ||
    (args.length === 1 && ['--wiki', '--full'].includes(args[0])),
  'Usage: run.cjs [--wiki|--full]',
);
run(args.length > 0, args.includes('--full')).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
