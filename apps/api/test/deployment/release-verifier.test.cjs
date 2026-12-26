const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { stampArtifacts } = require('../../../../deploy/release/build.cjs');
const {
  dependency,
  parseOptions,
  verify,
} = require('../../scripts/verify-release.cjs');
const { verifyArtifact } = require('../../scripts/release/artifacts.cjs');
const { mongoSchema } = require('../../scripts/release/schema.cjs');

const revision = '1'.repeat(40);
const different = '2'.repeat(40);

async function temp(test) {
  const directory = await mkdtemp(join(tmpdir(), 'knowbase-release-verifier-'));
  test.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function server(test, respond) {
  const service = createServer(respond).listen(0, '127.0.0.1');
  await once(service, 'listening');
  test.after(() => {
    service.closeAllConnections();
    return new Promise((resolve) => service.close(resolve));
  });
  return `http://127.0.0.1:${service.address().port}`;
}

test('stamps the exact built Web document and API artifact once', async (t) => {
  const root = await temp(t);
  const api = join(root, 'apps/api/dist/src');
  const web = join(root, 'apps/web/dist');
  await Promise.all([
    mkdir(api, { recursive: true }),
    mkdir(web, { recursive: true }),
  ]);
  await writeFile(join(web, 'index.html'), '<head></head><body>build</body>');
  assert.throws(
    () => stampArtifacts(root, `${revision}\n`),
    /Invalid release revision/,
  );
  assert.throws(() => stampArtifacts(root, revision), /ENOENT/);
  await writeFile(join(api, 'main.js'), '');
  stampArtifacts(root, revision);
  assert.equal(
    await readFile(join(api, 'release-revision'), 'utf8'),
    `${revision}\n`,
  );
  assert.match(
    await readFile(join(web, 'index.html'), 'utf8'),
    new RegExp(`content="${revision}"`),
  );
  assert.throws(() => stampArtifacts(root, different), /fresh Web build/);
});

test('checks both served artifacts and resolves Milvus from the active database route', async (t) => {
  const calls = [];
  const url = await server(t, (request, response) => {
    const path = new URL(request.url, 'http://localhost');
    calls.push(path.searchParams.get('_kb_release_check'));
    if (path.pathname === '/api/v1/health/release')
      return response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ revision }));
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<html><head><meta name=knowbase-release content='${revision}'></head></html>`,
      );
  });
  const env = join(await temp(t), 'runtime.env');
  await writeFile(
    env,
    'RAG_VECTOR_BACKEND=milvus\nMILVUS_TOKEN=fixture-token\n',
  );
  const options = await parseOptions([
    '--revision',
    revision,
    '--api-base',
    `${url}/api/v1/`,
    '--web',
    url,
    '--runtime-env',
    env,
  ]);
  const collection = {
    name: 'kb_vector_' + 'a'.repeat(32),
    dimensions: 3,
    space_id: 'b'.repeat(64),
  };
  const report = await verify(options, async (probe) => {
    if (probe.name === 'postgres') return { status: 'ok', collection };
    if (probe.name === 'milvus') assert.equal(probe.collection, collection);
    return { status: 'ok' };
  });
  assert.equal(report.status, 'passed');
  assert.equal(new Set(calls.filter(Boolean)).size, 2);
  assert.equal(report.checks.milvus.status, 'ok');
  assert.equal(report.checks.api.revision, revision);
  assert.doesNotMatch(
    JSON.stringify(report),
    /fixture-token|kb_vector_|b{64}|127\.0\.0\.1/,
  );
  await assert.rejects(
    parseOptions([
      '--revision',
      revision,
      '--api-base',
      'file:///etc/hosts',
      '--web',
      url,
      '--runtime-env',
      env,
    ]),
  );
  const blocked = await verify(options, async ({ name }) => {
    assert.notEqual(name, 'milvus');
    return name === 'postgres'
      ? { status: 'failed', reason: 'schema_missing', missing: ['027'] }
      : { status: 'ok' };
  });
  assert.equal(blocked.status, 'failed');
  assert.deepEqual(blocked.checks.postgres.missing, ['027']);
  assert.equal(blocked.checks.milvus.reason, 'vector_route_unverified');
});

test('rejects old versions, SPA fallbacks, redirects, duplicate markers and stalled responses', async (t) => {
  const marker = `<meta name="knowbase-release" content="${revision}">`;
  const origin = await server(t, (request, response) => {
    if (request.url.startsWith('/slow')) return;
    if (request.url.startsWith('/comment'))
      return response
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<head><!--${marker}--></head>`);
    if (request.url.startsWith('/redirect'))
      return response.writeHead(302, { location: '/api' }).end();
    if (request.url.startsWith('/api'))
      return response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ revision: different }));
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(`<head>${marker.repeat(2)}</head>`);
  });
  assert.deepEqual(
    await verifyArtifact('api', `${origin}/api`, revision, 1000),
    { status: 'failed', reason: 'version_mismatch', revision: different },
  );
  assert.equal(
    (await verifyArtifact('api', `${origin}/spa`, revision, 1000)).reason,
    'unexpected_response',
  );
  assert.equal(
    (await verifyArtifact('web', `${origin}/spa`, revision, 1000)).reason,
    'invalid_revision',
  );
  assert.equal(
    (await verifyArtifact('web', `${origin}/comment`, revision, 1000)).reason,
    'invalid_revision',
  );
  assert.equal(
    (await verifyArtifact('api', `${origin}/redirect`, revision, 1000))
      .httpStatus,
    302,
  );
  assert.equal(
    (await verifyArtifact('api', `${origin}/slow`, revision, 100)).reason,
    'timeout',
  );
});

test('a timed-out driver is stopped and raw connection data never reaches CLI output', async (t) => {
  const directory = await temp(t);
  const workerPath = join(directory, 'worker.cjs');
  await writeFile(workerPath, 'setInterval(() => {}, 500);');
  assert.deepEqual(await dependency({ timeout: 100 }, workerPath), {
    status: 'failed',
    reason: 'timeout',
  });
  const env = join(directory, 'runtime.env');
  const secret = 'fixture-redaction-secret';
  await writeFile(
    env,
    `RAG_VECTOR_BACKEND=elasticsearch\nMONGODB_URI=invalid-${secret}\n`,
  );
  const command = join(__dirname, '../../scripts/verify-release.cjs');
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      command,
      '--revision',
      revision,
      '--api-base',
      'http://127.0.0.1:1/api/v1',
      '--web',
      'http://127.0.0.1:1',
      '--runtime-env',
      env,
    ]),
    (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stderr, '');
      assert.doesNotMatch(error.stdout, new RegExp(secret));
      const report = JSON.parse(error.stdout);
      assert.equal(report.status, 'failed');
      assert.equal(report.checks.mongodb.reason, 'unavailable');
      assert.equal(report.checks.milvus.status, 'skipped');
      return true;
    },
  );
  await assert.rejects(
    promisify(execFile)(process.execPath, [command, '--runtime-env', env]),
    (error) => {
      assert.equal(error.code, 2);
      assert.deepEqual(JSON.parse(error.stdout), {
        schemaVersion: 1,
        status: 'invalid_configuration',
      });
      return true;
    },
  );
});

test('detects legacy Mongo indexes and missing or partial unique indexes', async () => {
  const catalog = {
    document_content: [
      { name: 'content_id_1' },
      { key: { contentId: 1 }, unique: true },
    ],
    ingestion_chunks: [
      { key: { key: 1, index: 1 }, unique: true, partialFilterExpression: {} },
    ],
    ingestion_embeddings: [{ key: { key: 1 }, unique: true }],
    document_evidence: [{ key: { contentId: 1, id: 1 }, unique: true }],
  };
  const db = {
    collection: (name) => ({
      listIndexes: () => ({
        toArray: async () => {
          if (!catalog[name])
            throw Object.assign(new Error('not found'), { code: 26 });
          return catalog[name];
        },
      }),
    }),
  };
  assert.deepEqual(await mongoSchema(db), ['002', '003', '004']);
  catalog.document_content.shift();
  delete catalog.ingestion_chunks[0].partialFilterExpression;
  catalog.document_assets = [{ key: { objectKey: 1 }, unique: true }];
  assert.deepEqual(await mongoSchema(db), []);
});
