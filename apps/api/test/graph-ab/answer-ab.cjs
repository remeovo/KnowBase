const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { providerRelay } = require('../model-gateway/provider-relay.cjs');
const { startGateway } = require('../model-gateway/environment.cjs');
const {
  GraphEnvironment,
  preflight,
  prepareActors,
  publish,
} = require('./retrieve.cjs');
const { normalizeText } = require('./evidence.cjs');

const root = path.resolve(__dirname, '../../../..');
const ids = ['atlas-route', 'hours', 'reverse'];
const schema = 'graph-ab-v2';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => JSON.stringify(value, null, 2);

async function prepare(model, targetOnly) {
  assert.equal(model, 'deepseek-flash');
  const raw = await fs.readFile(
    path.join(root, 'benchmarks', schema, 'corpus.json'),
  );
  const fixture = JSON.parse(raw);
  const plan = {
    schema,
    model,
    rounds: 1,
    maxCalls: targetOnly ? 18 : 40,
    maxTokens: targetOnly ? 32000 : 55000,
    topK: fixture.topK,
    arms: ['production-retrieval', 'directed-route-evidence'],
    cases: (targetOnly ? ids.slice(0, 1) : ids).map((id) =>
      fixture.cases.find((item) => item.id === id),
    ),
    fixtureSha256: hash(raw),
    source: (await fingerprint(path.join(root, 'apps/api/src'))).sha256,
    compiled: (await fingerprint(path.join(root, 'apps/api/dist/src'))).sha256,
    tools: (await fingerprint(__dirname)).sha256,
  };
  return { fixture, plan };
}

async function collect(env, actors, report, meter, save, plan, titles) {
  for (const arm of plan.arms) {
    if (arm === 'directed-route-evidence') {
      await env.stopApplication();
      env.applicationOptions.env.RAG_DIRECTED_ROUTE_EVIDENCE = 'true';
      await env.launchApplication();
    }
    for (const item of plan.cases) {
      assert.equal(meter.snapshot().stopReason, null);
      const before = meter.snapshot().calls;
      const start = performance.now();
      const row = { arm, id: item.id };
      report.rows.push(row);
      try {
        row.answer = await actors.reader(
          'POST',
          '/rag/answer',
          { question: item.question, topK: plan.topK },
          201,
        );
      } catch (error) {
        if (
          error.actual !== 502 ||
          !error.message.includes('MODEL_INVALID_RESPONSE') ||
          meter.snapshot().stopReason
        )
          throw error;
        row.answer = {
          status: 'api-error',
          code: 'MODEL_INVALID_RESPONSE',
          citations: [],
        };
      } finally {
        row.elapsedMs = performance.now() - start;
        row.calls = meter.snapshot().calls - before;
        await save();
      }
      assert.equal(meter.snapshot().stopReason, null);
      row.sources = [];
      for (const citation of row.answer.citations) {
        assert.notEqual(titles[citation.documentId], 'private');
        if (!citation.sourceReference) {
          row.sources.push({
            title: titles[citation.documentId],
            locatable: false,
          });
          continue;
        }
        const route = `/documents/${citation.documentId}/source?${new URLSearchParams(citation.sourceReference)}`;
        const source = await actors.reader('GET', route);
        await actors.outsider('GET', route, undefined, 403);
        row.sources.push({
          title: titles[citation.documentId],
          locatable: true,
          quotes: (citation.quotes ?? []).map((quote) =>
            normalizeText(source.excerpt).includes(normalizeText(quote)),
          ),
        });
      }
      await save();
      console.log(
        JSON.stringify({
          arm,
          id: item.id,
          status: row.answer.status,
          calls: row.calls,
        }),
      );
    }
  }
}

async function run(output, values) {
  const { fixture, plan } = await prepare(values.model, values['target-only']);
  const meter = requestBudget(plan);
  if (values.execute)
    assert.deepEqual(
      plan,
      JSON.parse(await fs.readFile(values.execute, 'utf8')),
    );
  await fs.mkdir(output, { mode: 0o700 });
  await fs.writeFile(path.join(output, 'plan.json'), json(plan), {
    flag: 'wx',
    mode: 0o600,
  });
  if (!values.execute)
    return console.log(json({ status: 'preview-no-model-calls', ...plan }));
  await preflight();
  const env = new GraphEnvironment(schema);
  const report = { plan, rows: [], events: [] };
  const save = () =>
    fs.writeFile(
      path.join(output, 'answers.private.json'),
      json({ ...report, budget: meter.snapshot() }),
      { mode: 0o600 },
    );
  let relay, gateway;
  try {
    const secrets = JSON.parse(await fs.readFile(values.credentials, 'utf8'));
    relay = await providerRelay({
      baseURL: secrets.DEEPSEEK_BASE_URL,
      apiKey: secrets.DEEPSEEK_API_KEY,
      budget: meter,
      output: path.join(output, 'model.private.jsonl'),
    });
    gateway = await startGateway({
      upstream: relay.baseURL,
      python: values.python,
      output,
    });
    Object.assign(env.applicationEnvironment, {
      CHAT_MODEL_PROVIDER: 'litellm',
      LITELLM_MODEL: plan.model,
      LITELLM_BASE_URL: gateway.origin + '/v1',
      LITELLM_API_KEY: gateway.key,
    });
    await env.start(output);
    const actors = await prepareActors(env, report.events);
    const titles = await publish(actors, fixture, env);
    await collect(env, actors, report, meter, save, plan, titles);
    assert.deepEqual(
      plan,
      (await prepare(values.model, values['target-only'])).plan,
    );
    report.complete = true;
  } finally {
    try {
      await env.close();
      report.cleaned = (await env.compose('ps', '-aq')).length === 0;
    } finally {
      report.gatewayCleaned = (
        await Promise.allSettled([gateway?.close(), relay?.close()])
      ).every((result) => result.status === 'fulfilled');
      await save();
    }
  }
  assert.ok(report.cleaned && report.gatewayCleaned);
}

if (require.main === module) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: 'string' },
      'target-only': { type: 'boolean' },
      execute: { type: 'string' },
      credentials: { type: 'string' },
      python: { type: 'string' },
    },
  });
  assert.equal(positionals.length, 1);
  run(path.resolve(positionals[0]), values).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
