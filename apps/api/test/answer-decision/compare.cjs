const fs = require('node:fs/promises'),
  path = require('node:path'),
  assert = require('node:assert/strict'),
  { createHash } = require('node:crypto');
const repo = path.resolve(__dirname, '../../../..');
const { parseArgs, parseEnv } = require('node:util');
const { apiRequire, load } = require(
  repo + '/tools/modernization/shadow-runtime.cjs',
);
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { requestBudget } = require(
  repo + '/apps/api/test/ingestion/answer-output/request-budget.cjs',
);
const { providerRelay } = require(
  repo + '/apps/api/test/model-gateway/provider-relay.cjs',
);
const { startGateway } = require(
  repo + '/apps/api/test/model-gateway/environment.cjs',
);
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: 'boolean', default: false },
      'fixed-pools': { type: 'boolean', default: false },
      cases: { type: 'string' },
      model: { type: 'string' },
      profile: { type: 'string', default: 'development' },
      'api-config': { type: 'string' },
      'gateway-config': { type: 'string' },
      'gateway-python': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
    },
  });
  assert.equal(positionals.length, 1, 'Expected a new output directory');
  assert.equal(values.model, 'deepseek-flash', 'Only Flash is allowed');
  assert.ok(['development', 'acceptance'].includes(values.profile));
  const readConfig = async (file) =>
    file.endsWith('.json')
      ? JSON.parse(await fs.readFile(file, 'utf8'))
      : parseEnv(await fs.readFile(file, 'utf8'));
  const corpusPath =
    repo +
    (values['fixed-pools']
      ? '/benchmarks/answer-decision-v1/corpus.json'
      : '/benchmarks/answer-refinement-v1/corpus.json');
  const bytes = await fs.readFile(corpusPath);
  const corpus = JSON.parse(bytes);
  if (values.cases) {
    assert.equal(
      values.profile,
      'development',
      'Subset is only for screening',
    );
    const ids = values.cases.split(',');
    assert.ok(ids.every((id) => corpus.cases.some((q) => q.id === id)));
    corpus.cases = corpus.cases.filter((q) => ids.includes(q.id));
  }
  const plan = {
    model: values.model,
    rounds: values.profile === 'acceptance' ? 3 : 1,
    maxCalls: Number(values['max-calls']),
    maxTokens: Number(values['max-tokens']),
    corpusSha256: createHash('sha256').update(bytes).digest('hex'),
    caseIds: corpus.cases.map((q) => q.id),
    variants: ['refinement', 'decision'],
    source: await fingerprint(path.join(repo, 'apps/api/src')),
    compiled: await fingerprint(path.join(repo, 'apps/api/dist/src')),
    fixedPools: values['fixed-pools'],
    scope: values['fixed-pools']
      ? 'Synthetic fixed-authorized pools; actual decision/answer models only, not retrieval or production permission acceptance.'
      : 'Synthetic reference-hop stress corpus; real ES/Milvus/Nomic/BGE and production answer services; in-memory document and source-lease scope; no business data writes and not authorization acceptance.',
  };
  requestBudget(plan);
  const output = path.resolve(positionals[0]);
  await fs.mkdir(output, { recursive: false, mode: 0o700 });
  await fs.writeFile(
    output + '/plan.json',
    JSON.stringify(plan, null, 2),
    {
      mode: 0o600,
    },
  );
  if (!values.execute) {
    console.log(
      JSON.stringify({ status: 'preview-no-model-calls', plan }),
    );
    return;
  }
  const meter = requestBudget(plan),
    report = { plan, status: 'initializing', records: [] };
  let r, relay, gateway;
  const save = () =>
    fs.writeFile(
      output + '/report.private.json',
      JSON.stringify({ ...report, budget: meter.snapshot() }, null, 2),
      { mode: 0o600 },
    );
  await save();
  try {
    r = values['fixed-pools']
      ? await require('./fixed-fixture.cjs').open(corpusPath)
      : await require('../answer-refinement/retrieval-fixture.cjs').open(
          corpusPath,
          await readConfig(values['api-config']),
        );
    const credentials = await readConfig(values['gateway-config']);
    relay = await providerRelay({
      baseURL: credentials.DEEPSEEK_BASE_URL,
      apiKey: credentials.DEEPSEEK_API_KEY,
      budget: meter,
      output: output + '/telemetry.private.jsonl',
    });
    gateway = await startGateway({
      upstream: relay.baseURL,
      output,
      python: values['gateway-python'],
    });
    const { ConfigService } = apiRequire('@nestjs/config');
    const model = new (load(
      'answer/litellm-chat-model.service.js',
    ).LiteLlmChatModelService)(
      new ConfigService({
        LITELLM_BASE_URL: gateway.origin + '/v1',
        LITELLM_API_KEY: gateway.key,
        LITELLM_MODEL: plan.model,
      }),
    );
    report.status = 'collecting';
    await save();
    for (let round = 1; round <= plan.rounds; round++)
      for (const [index, q] of corpus.cases.entries()) {
        r.select?.(q);
        const first = await r.retrieval.retrieve(q.question, 5, r.user);
        for (const variant of (index + round) % 2
          ? ['decision', 'refinement']
          : ['refinement', 'decision']) {
          assert.equal(
            meter.snapshot().stopReason,
            null,
            'Provider guard stopped',
          );
          const events = [],
            calls = [];
          let pass = 0;
          const retrieval = {
            retrieve: async (query, topK, user) => {
              const result =
                pass++ === 0 && query === q.question
                  ? first
                  : await r.retrieval.retrieve(query, topK, user);
              calls.push({ query, items: result.items });
              return result;
            },
          };
          const { AnswerTelemetry } = load(
            'observability/answer-telemetry.js',
          );
          const observability = {
            startAnswerTrace: () => ({
              telemetry: new AnswerTelemetry((e) => events.push(e)),
            }),
            recordRetrieval() {},
            recordGrounding() {},
            recordGeneration() {},
            completeAnswer(t, _r, status) {
              t.telemetry.finish(status);
            },
            failAnswer(t, e) {
              t.telemetry.finish({ status: 'error', errorCode: e.code });
            },
          };
          const sourceAccess = new (load(
            'answer/answer-source-access.service.js',
          ).AnswerSourceAccessService)({
            validate: async (refs) => {
              for (const ref of refs)
                assert.ok(
                  r.docs.some(
                    (d) =>
                      d.id === ref.documentId && d.version === ref.version,
                  ),
                );
            },
            publish: async (_r, _u, send) => send(),
          });
          const service = new (load(
            'answer/answer.service.js',
          ).AnswerService)(
            retrieval,
            r.parent,
            new (load(
              'answer/answer-generation.service.js',
            ).AnswerGenerationService)(model, r.prompts),
            new (load(
              'answer/answer-citation.service.js',
            ).AnswerCitationService)(),
            observability,
            sourceAccess,
            variant === 'refinement'
              ? new (load(
                  'answer/answer-query-refinement.service.js',
                ).AnswerQueryRefinementService)(model)
              : undefined,
            variant === 'decision'
              ? require('./runtime.cjs').decisionFlow({
                  model,
                  prompts: r.prompts,
                  parent: r.parent,
                  retrieval,
                  sourceAccess,
                })
              : undefined,
          );
          const before = meter.snapshot().calls,
            started = performance.now();
          const result = await service.answer(
            { question: q.question, topK: 5 },
            r.user,
          );
          report.records.push({
            round,
            id: q.id,
            variant,
            expectedStatus: q.status,
            result,
            retrievals: calls,
            elapsedMs: performance.now() - started,
            actualCalls: meter.snapshot().calls - before,
            events,
          });
          await save();
          console.log(
            JSON.stringify({
              round,
              id: q.id,
              variant,
              status: result.status,
              retrievals: calls.length,
              calls: meter.snapshot().calls - before,
            }),
          );
          assert.equal(
            meter.snapshot().stopReason,
            null,
            'Provider guard stopped',
          );
        }
      }
    report.status = 'collected-requires-semantic-review';
  } catch (e) {
    report.status = 'stopped-no-automatic-continuation';
    report.error = e.name + ': ' + e.message.slice(0, 180);
    process.exitCode = 1;
  } finally {
    const cleanupErrors = [];
    for (const close of [
      () => gateway?.close(),
      () => relay?.close(),
      () => r?.cleanup(),
    ]) {
      try {
        await close();
      } catch {
        cleanupErrors.push('cleanup-failed');
      }
    }
    report.cleaned = cleanupErrors.length === 0;
    try {
      assert.deepEqual(
        await fingerprint(path.join(repo, 'apps/api/src')),
        plan.source,
        'Source changed',
      );
      assert.deepEqual(
        await fingerprint(path.join(repo, 'apps/api/dist/src')),
        plan.compiled,
        'Build changed',
      );
      report.fingerprintsUnchanged = true;
    } catch {
      report.fingerprintsUnchanged = false;
    }
    if (!report.cleaned || !report.fingerprintsUnchanged) {
      report.status = 'failed-cleanup-or-source-freeze';
      process.exitCode = 1;
    }
    await save();
    console.log(
      JSON.stringify({
        status: report.status,
        records: report.records.length,
        budget: meter.snapshot(),
        error: report.error,
      }),
    );
  }
}
main().catch((e) => {
  console.error(e.name + ': ' + e.message.slice(0, 180));
  process.exitCode = 1;
});
