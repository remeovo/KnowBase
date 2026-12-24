const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { GraphEnvironment, publish } = require('./retrieve.cjs');

test('split screening uses strict bounded KG extraction without dropping code or enabling the third lane', () => {
  const { applicationEnvironment: settings } = new GraphEnvironment(
    'graph-ab-v1',
    '--split-graph',
  );
  for (const [key, value] of Object.entries({
    M8_RECALL_ONLY: 'false',
    M8_BOUNDED_GRAPH: 'false',
    RAG_DIRECTED_ROUTE_EVIDENCE: 'false',
    OLLAMA_KG_SPLIT_ON_OVERFLOW: 'true',
    OLLAMA_KG_PROSE_ONLY: 'false',
    OLLAMA_KG_MAX_OUTPUT_TOKENS: '768',
    OLLAMA_KG_TIMEOUT_MS: '35000',
  }))
    assert.equal(settings[key], value, key);
});

test('rejects an unbounded split build window before contacting model or test services', () => {
  const result = spawnSync(
    process.execPath,
    [
      path.join(__dirname, 'public-workflow-run.cjs'),
      'unused-output',
      'graph-public-workflows-v3',
      '--split-graph',
    ],
    {
      env: { ...process.env, M8_KG_BUILD_WAIT_MINUTES: '61' },
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /M8_KG_BUILD_WAIT_MINUTES must be an integer from 1 to 60/u,
  );
});

test('does not hand a partly active snapshot to scoring when the split build still exceeds the limit', async () => {
  const fixture = { documents: { runbook: 'body' }, restricted: [] };
  const owner = async (method) =>
    method === 'GET'
      ? { ingestion: { task: { state: 'completed' } } }
      : { id: 'doc-id' };
  const failure = {
    id: 'doc-id',
    stage: 'graph_extract',
    completed: 22,
    total: 125,
    receipt_status: 'RETRY',
    reason: 'output-limit',
  };
  const args = [];
  const env = {
    source: {
      async query(_statement, parameters) {
        args.push(parameters);
        return args.length === 1 ? [{ pipeline: 'rag', total: 1 }] : [failure];
      },
    },
  };
  const observed = [];
  const snapshots = [];
  await assert.rejects(
    publish(
      { owner, admin: async () => {} },
      fixture,
      env,
      (failures) => observed.push(...failures),
      {
        stopOnOutputLimit: true,
        onIndexProgress: (snapshot) => snapshots.push(snapshot),
      },
    ),
    /strict holdout cannot score a partial snapshot/u,
  );
  assert.deepEqual(args, [
    [['doc-id'], ['rag', 'kg']],
    [['doc-id'], true],
  ]);
  const { id: _id, ...details } = failure;
  assert.deepEqual(observed, [{ title: 'runbook', ...details }]);
  assert.deepEqual(snapshots, [{ expected: 1, active: { rag: 1, kg: 0 } }]);
});

test('does not hand an active snapshot to scoring if progress cannot be saved', async () => {
  const fixture = { documents: { runbook: 'body' }, restricted: [] };
  const actor = async (method) =>
    method === 'GET'
      ? { ingestion: { task: { state: 'completed' } } }
      : { id: 'doc-id' };
  const env = {
    source: {
      query: async () => [
        { pipeline: 'rag', total: 1 },
        { pipeline: 'kg', total: 1 },
      ],
    },
  };
  await assert.rejects(
    publish({ owner: actor, admin: actor }, fixture, env, undefined, {
      onIndexProgress: async () => {
        throw new Error('write failed');
      },
    }),
    /Could not record index progress/u,
  );
});
