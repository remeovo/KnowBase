const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { validRevision } = require('../../scripts/release/artifacts.cjs');
const { LifecycleEnvironment } = require('../access-lifecycle/environment.cjs');

class ReleaseEnvironment extends LifecycleEnvironment {
  async launchApplication() {
    const mongo = new URL(this.applicationOptions.env.MONGODB_URI);
    mongo.pathname = '/knowbase';
    this.applicationOptions.env.MONGODB_URI = mongo.toString();
    this.db = this.mongo.db('knowbase');
    for (const migration of [
      'init/001_document_content.js',
      'migrations/002_fix_document_content_indexes.js',
      'migrations/003_ingestion_indexes.js',
      'migrations/004_document_evidence.js',
    ])
      await this.compose(
        'exec',
        '-T',
        'mongo',
        'mongosh',
        '--quiet',
        '--file',
        `/schema/${migration}`,
      );
    await super.launchApplication();
  }
}

test(
  'verifies the stamped Web/API and real isolated dependencies, then rejects a stale release',
  { timeout: 300000 },
  async (t) => {
    const revision = process.env.RELEASE_TEST_REVISION;
    assert.ok(
      validRevision(revision),
      'Set RELEASE_TEST_REVISION to the stamped fixture revision',
    );
    const index = await readFile(
      join(__dirname, '../../../web/dist/index.html'),
    );
    const env = new ReleaseEnvironment();
    const directory = await mkdtemp(join(tmpdir(), 'knowbase-release-e2e-'));
    t.after(async () => {
      try {
        await env.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    await env.start(directory);
    const config = env.applicationOptions.env;
    for (const index of [
      config.ELASTICSEARCH_DOCUMENT_INDEX,
      config.ELASTICSEARCH_CHUNK_INDEX,
    ])
      if (!(await env.elastic.indices.exists({ index })))
        await env.elastic.indices.create({ index });
    if (!(await env.objects.bucketExists(config.RUSTFS_BUCKET)))
      await env.objects.makeBucket(config.RUSTFS_BUCKET, 'us-east-1');

    const web = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' }).end(index);
    }).listen(0, '127.0.0.1');
    await once(web, 'listening');
    t.after(() => {
      web.closeAllConnections();
      return new Promise((resolve) => web.close(resolve));
    });
    const health = await fetch(`${env.baseUrl}/api/v1/health/release`);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await health.json(), { revision });
    const envFile = join(directory, 'runtime.env');
    const keys =
      /^(POSTGRES_|RAG_VECTOR_BACKEND$|MONGODB_URI$|RABBITMQ_URL$|RUSTFS_|ELASTICSEARCH_|NEO4J_|MILVUS_)/;
    await writeFile(
      envFile,
      Object.entries(config)
        .filter(([key, value]) => keys.test(key) && typeof value === 'string')
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join('\n'),
      { mode: 0o600 },
    );
    const run = (expected) =>
      promisify(execFile)(process.execPath, [
        join(__dirname, '../../scripts/verify-release.cjs'),
        '--revision',
        expected,
        '--api-base',
        `${env.baseUrl}/api/v1`,
        '--web',
        `http://127.0.0.1:${web.address().port}`,
        '--runtime-env',
        envFile,
        '--timeout-ms',
        '12000',
      ]);
    const report = JSON.parse((await run(revision)).stdout);
    assert.equal(report.status, 'passed');
    assert.equal(
      report.checks.milvus.status,
      config.RAG_VECTOR_BACKEND === 'milvus' ? 'ok' : 'skipped',
    );
    if (config.RAG_VECTOR_BACKEND === 'milvus') {
      await env.source.query(
        "UPDATE kh_vector_route SET backend = 'elasticsearch' WHERE id = 1",
      );
      const rollback = JSON.parse((await run(revision)).stdout);
      assert.equal(rollback.checks.milvus.status, 'ok');

      const [active] = await env.source.query(
        `SELECT collection.name, collection.dimensions FROM kh_vector_route route
         JOIN kh_vector_collection collection ON collection.name = route.collection_name
         WHERE route.id = 1`,
      );
      try {
        await env.source.query(
          'UPDATE kh_vector_collection SET dimensions = $1 WHERE name = $2',
          [active.dimensions === 2 ? 3 : 2, active.name],
        );
        await assert.rejects(run(revision), (error) => {
          assert.equal(error.code, 1);
          assert.doesNotMatch(error.stdout, /kb_vector_/);
          const mismatch = JSON.parse(error.stdout);
          assert.deepEqual(mismatch.checks.milvus, {
            status: 'failed',
            reason: 'vector_schema_mismatch',
          });
          return true;
        });
      } finally {
        await env.source.query(
          'UPDATE kh_vector_collection SET dimensions = $1 WHERE name = $2',
          [active.dimensions, active.name],
        );
      }
    }

    await env.source.query(
      'ALTER TABLE kh_document DROP COLUMN source_withdrawn',
    );
    const wrongVersion = (revision === '1'.repeat(40) ? '2' : '1').repeat(40);
    await assert.rejects(run(wrongVersion), (error) => {
      assert.equal(error.code, 1);
      const stale = JSON.parse(error.stdout);
      assert.equal(stale.checks.api.reason, 'version_mismatch');
      assert.equal(stale.checks.web.reason, 'version_mismatch');
      assert.deepEqual(stale.checks.postgres, {
        status: 'failed',
        reason: 'schema_missing',
        missing: ['027'],
      });
      return true;
    });
  },
);
