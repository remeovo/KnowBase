const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const {
  LifecycleEnvironment,
  eventually,
} = require('../access-lifecycle/environment.cjs');
const { publish } = require('../access-lifecycle/fixtures.cjs');

const digest =
  '751f370ddc0409df30324795fe48471e33d3cbd56ba40f199b683df4837a2ea4';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function upload(actor, bytes, label) {
  const data = new FormData();
  data.set('file', new Blob([bytes], { type: 'image/png' }), `${label}.png`);
  data.set('title', label);
  data.set('visibility', 'TEAM');
  data.set('team', 'quality');
  return actor('POST', '/documents', data, 201);
}

async function waitForState(env, id, expected) {
  let task;
  await eventually(
    async () => {
      task = await env.task(id);
      const state = task?.state;
      return [
        'needs_review',
        'completed',
        'failed',
        'canceled',
        'superseded',
      ].includes(state);
    },
    'parse terminal state',
    45000,
  );
  if (expected) assert.equal(task.state, expected);
  return task;
}

async function ocrControl(env, owner, bytes, name) {
  const { id } = await upload(owner, bytes, name);
  const task = await waitForState(env, id);
  assert.ok(['needs_review', 'completed'].includes(task.state));
  const route = `/documents/${id}`;
  const draft = task.state === 'needs_review';
  const content = draft
    ? await owner('GET', `${route}/parse-drafts/${task.id}`)
    : (await env.ready(owner, id)).content;
  const { items } = await owner(
    'GET',
    `${route}/evidence?limit=100${draft ? `&draftTaskId=${task.id}` : ''}`,
  );
  assert.ok(content.markdown.length);
  assert.ok(items.some(({ id }) => id === 'original-image'));
  assert.ok(!items.some(({ kind }) => kind === 'chart_calibration'));
  return {
    state: task.state,
    issues: content.quality?.issues.map(({ code }) => code) ?? [],
    markdownSha256: hash(
      content.markdown.replace(/\]\([^\n)]+\)/gu, '](<asset>)'),
    ),
  };
}

async function testReview(env, actors, bytes) {
  const { owner, reader, outsider } = actors;
  const { id } = await upload(owner, bytes, 'ONS 2022 CPI chart');
  const route = `/documents/${id}`;
  const task = await waitForState(env, id, 'needs_review');
  const draft = await owner('GET', `${route}/parse-drafts/${task.id}`);
  assert.equal(draft.ready, false);
  assert.ok(
    draft.quality.issues.some(
      ({ code }) => code === 'CHART_CALIBRATION_REVIEW_REQUIRED',
    ),
  );
  const evidenceRoute = `${route}/evidence?draftTaskId=${task.id}&limit=100`;
  const { items } = await owner('GET', evidenceRoute);
  const original = items.find(
    ({ data }) => data.representation === 'original_image',
  );
  const candidate = items.find(({ kind }) => kind === 'chart_calibration');
  assert.equal(candidate.data.review, 'needs_review');
  assert.equal(candidate.data.inputSha256, digest);
  assert.equal(candidate.data.inputEvidenceId, original.id);
  assert.deepEqual(candidate.objectKeys, original.objectKeys);
  assert.equal(candidate.data.peak.month.month, '2022-10');
  assert.ok(Math.abs(candidate.data.peak.ordinate.value - 11.1) < 0.25);
  assert.ok(!draft.markdown.includes(candidate.text));
  const imageRoute =
    '/storage/access?key=' + encodeURIComponent(original.objectKeys[0]);
  const ticket = await owner('GET', imageRoute);
  const originalReply = await fetch(ticket.url, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(originalReply.status, 200);
  assert.equal(hash(Buffer.from(await originalReply.arrayBuffer())), digest);
  await outsider('GET', imageRoute, undefined, 403);
  await reader('GET', evidenceRoute, undefined, 403);
  await outsider('GET', evidenceRoute, undefined, 403);
  const heads = await env.source.query(
    'SELECT 1 FROM kh_index_head WHERE document_id=$1 AND generation IS NOT NULL',
    [id],
  );
  assert.equal(heads.length, 0);
  await owner('POST', route + '/submit-review', {}, 422);
  const decision = {
    taskId: task.id,
    accept: true,
    note: '核对原图并采用正文',
  };
  await owner(
    'POST',
    route + '/parse-review',
    { ...decision, acknowledgeIssues: false },
    400,
  );
  await owner(
    'POST',
    route + '/parse-review',
    { ...decision, acknowledgeIssues: true },
    201,
  );
  await publish({ env, actors }, await env.ready(owner, id));
  const indexed = await env.elastic.search({
    index: 'acceptance_chunks',
    query: { term: { document_id: id } },
    size: 100,
  });
  assert.ok(indexed.hits.hits.length);
  assert.ok(
    indexed.hits.hits.every(
      ({ _source }) => !_source.content.includes(candidate.text),
    ),
  );
  const current = await reader('GET', route + '/evidence?limit=100');
  assert.ok(
    current.items.some(
      ({ id, data }) => id === candidate.id && data.review === 'needs_review',
    ),
  );
  return {
    indexed: indexed.hits.hits.length,
    month: candidate.data.peak.month.month,
    value: candidate.data.peak.ordinate.value,
  };
}

async function workerEnvironment(overrides = {}) {
  const python = process.env.CHART_CALIBRATION_PYTHON;
  const modelHome = process.env.CHART_CALIBRATION_MODEL_HOME;
  assert.ok(python && modelHome && process.env.MINERU_BASE_URL);
  for (const setting of [process.env.MINERU_BASE_URL, 'http://127.0.0.1:11434'])
    assert.equal(new URL(setting).hostname, '127.0.0.1');
  const tags = await fetch('http://127.0.0.1:11434/api/tags', {
    signal: AbortSignal.timeout(2000),
  }).then((reply) => reply.json());
  const revision = (name) =>
    tags.models.find((row) => row.name === name)?.digest;
  const embedding = revision('nomic-embed-text:latest');
  const graph = revision('qwen2.5:0.5b');
  assert.match(embedding, /^[a-f0-9]{64}$/u);
  assert.match(graph, /^[a-f0-9]{64}$/u);
  const env = new LifecycleEnvironment();
  env.applicationEntrypoint = undefined;
  env.applicationIpc = false;
  Object.assign(env.applicationEnvironment, {
    DOCUMENT_PARSER: 'mineru',
    MINERU_BASE_URL: process.env.MINERU_BASE_URL,
    INGESTION_TASK_LEASE_MS: '120000',
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    EMBEDDING_MODEL_REVISION: embedding,
    OLLAMA_KG_MODEL_REVISION: graph,
    IMAGE_ANALYSIS_MODE: 'ocr',
    CHART_CALIBRATION_ENABLED: 'true',
    CHART_CALIBRATION_PYTHON: python,
    CHART_CALIBRATION_MODEL_HOME: modelHome,
    CHART_CALIBRATION_MODEL_REVISION: 'mineru-4.2.3-ppocr-onnx',
    ...overrides,
  });
  return env;
}

async function run() {
  const [file, directory] = process.argv.slice(2);
  assert.ok(file && directory);
  const bytes = await readFile(file);
  assert.equal(hash(bytes), digest);
  const output = resolve(directory);
  await mkdir(output, { mode: 0o700 });
  const env = await workerEnvironment();
  try {
    await env.start(output);
    const actors = Object.fromEntries(
      await Promise.all(
        ['owner', 'admin', 'reader', 'outsider'].map(async (role) => [
          role,
          await env.login(role),
        ]),
      ),
    );
    const review = await testReview(env, actors, bytes);
    await env.stopApplication();
    const slow = join(output, 'slow-ocr');
    await writeFile(slow, '#!/bin/sh\nexec /bin/sleep 30\n', {
      mode: 0o700,
      flag: 'wx',
    });
    Object.assign(env.applicationOptions.env, {
      CHART_CALIBRATION_PYTHON: slow,
      CHART_CALIBRATION_TIMEOUT_MS: '1000',
    });
    await env.launchApplication();
    const timedOut = await ocrControl(
      env,
      actors.owner,
      bytes,
      'Chart timeout control',
    );
    assert.match(
      await readFile(join(output, 'api.log'), 'utf8'),
      /"event":"ingestion\.chart\.review"[^\n]*"outcome":"timeout"/,
    );
    await env.stopApplication();
    env.applicationOptions.env.CHART_CALIBRATION_ENABLED = 'false';
    await env.launchApplication();
    const disabled = await ocrControl(
      env,
      actors.owner,
      bytes,
      'Chart disabled control',
    );
    assert.deepEqual(timedOut, disabled);
    return { review, timeout: timedOut, paidCalls: 0 };
  } finally {
    await env.close();
  }
}

if (require.main === module)
  run()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });

module.exports = { upload, waitForState, workerEnvironment };
