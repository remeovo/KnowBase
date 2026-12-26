const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs, parseEnv } = require('node:util');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { open } = require('../answer-decision/fixed-fixture.cjs');
const { decisionFlow } = require('../answer-decision/runtime.cjs');
const { newArchive } = require('../ingestion/assessment/archive.cjs');
const {
  evaluationTransport,
} = require('../ingestion/answer-output/evaluation-transport.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
const {
  modelFailure,
} = require('../ingestion/answer-output/model-failure.cjs');
const {
  fingerprint,
  gitState,
} = require('../ingestion/complex-quality/trace.cjs');

const repo = path.resolve(__dirname, '../../../..');
const corpusFile = path.join(
  repo,
  'benchmarks/knowbase-policy-dates-v1/corpus.json',
);
const flashModel = 'deepseek-flash';

const localModel = 'qwen2.5:0.5b';

async function openFlash(meter, output, fetcher) {
  assert.ok(
    process.env.QUALITY_RUNTIME_ENV_FILE,
    'QUALITY_RUNTIME_ENV_FILE required',
  );
  const credentials = parseEnv(
    await fs.readFile(process.env.QUALITY_RUNTIME_ENV_FILE, 'utf8'),
  );
  const baseURL = credentials.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
  assert.equal(new URL(baseURL).origin, 'https://api.deepseek.com');
  const { ConfigService } = apiRequire('@nestjs/config');
  const { DeepSeekChatModelService } = load(
    'answer/deepseek-chat-model.service.js',
  );
  const provider = new DeepSeekChatModelService(
    new ConfigService({
      DEEPSEEK_API_KEY: credentials.DEEPSEEK_API_KEY,
      DEEPSEEK_BASE_URL: baseURL,
      DEEPSEEK_MODEL: flashModel,
    }),
  );
  globalThis.fetch = evaluationTransport({
    baseURL,
    budget: meter,
    output: path.join(output, 'telemetry.jsonl'),
    fetcher,
  });
  return provider;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: 'boolean' },
      screen: { type: 'boolean' },
      cases: { type: 'string' },
      local: { type: 'boolean' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
    },
  });
  assert.equal(positionals.length, 1, 'Expected a new output directory');
  const input = await fs.readFile(corpusFile);
  const corpus = JSON.parse(input);
  assert.ok(!(values.cases && values.screen), 'Use --cases or --screen');
  const ids =
    values.cases?.split(',') ?? (values.screen ? corpus.screen : undefined);
  if (ids)
    assert.ok(
      ids.length &&
        ids.every((id) => corpus.cases.some((item) => item.id === id)),
      'Unknown case',
    );
  const cases = corpus.cases.filter((item) => !ids || ids.includes(item.id));
  const work = cases.map((item) => ({ item, reversed: false }));
  for (const id of corpus.reverse) {
    const item = cases.find((candidate) => candidate.id === id);
    if (item) work.push({ item, reversed: true });
  }
  const model = values.local ? localModel : flashModel;
  const plan = {
    model,
    rounds: 1,
    ...(values.local
      ? {}
      : {
          maxCalls: Number(values['max-calls']),
          maxTokens: Number(values['max-tokens']),
        }),
    corpusSha256: createHash('sha256').update(input).digest('hex'),
    git: gitState(),
    compiled: await fingerprint(
      path.join(repo, 'apps/api/dist/src/modules/answer'),
    ).then(({ sha256 }) => sha256),
    scope:
      'Current decision workflow and citation checks with fixed synthetic source pools. Retrieval and source permission stores are substituted. Main pass runs the workflow once per question; reversed pools probe sensitivity to source order.',
    cases: work.map(({ item, reversed }) => ({ id: item.id, reversed })),
  };
  const meter = values.local ? undefined : requestBudget(plan);
  const output = path.resolve(positionals[0]);
  const save = await newArchive(output);
  await save('plan.json', plan);
  if (!values.execute) {
    console.log(JSON.stringify({ status: 'preview-no-model-calls', ...plan }));
    return;
  }

  const report = { plan, records: [], status: 'collecting' };
  const originalFetch = globalThis.fetch;
  try {
    const { ConfigService } = apiRequire('@nestjs/config');
    const fixture = await open(corpusFile);
    const provider = values.local
      ? new (load(
          'answer/ollama-chat-model.service.js',
        ).OllamaChatModelService)(
          new ConfigService({
            OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
            OLLAMA_CHAT_MODEL: localModel,
          }),
        )
      : await openFlash(meter, output, originalFetch);
    const docs = new Map(fixture.docs.map((doc) => [doc.id, doc]));
    const { AnswerSourceAccessService } = load(
      'answer/answer-source-access.service.js',
    );
    const sourceAccess = new AnswerSourceAccessService({
      validate: async (refs) => {
        for (const ref of refs)
          assert.equal(docs.get(ref.documentId)?.version, ref.version);
      },
      publish: async (_refs, _user, send) => send(),
    });
    const { AnswerGenerationService } = load(
      'answer/answer-generation.service.js',
    );
    const { AnswerCitationService } = load('answer/answer-citation.service.js');
    const { AnswerService } = load('answer/answer.service.js');
    const { AnswerTelemetry } = load('observability/answer-telemetry.js');
    const observability = {
      startAnswerTrace: () => ({ telemetry: new AnswerTelemetry(() => {}) }),
      recordRetrieval() {},
      recordGrounding() {},
      recordGeneration() {},
      completeAnswer(trace, _result, status) {
        trace.telemetry.finish(status);
      },
      failAnswer(trace, error) {
        trace.telemetry.finish({ status: 'error', errorCode: error.code });
      },
    };
    const { AnswerFailure } = load('answer/answer-failure.js');
    let answeredRequests = 0;
    for (const { item, reversed } of work) {
      if (meter?.snapshot().stopReason) break;
      // The fixture and model see input evidence and question, never the expected outcome.
      fixture.select({ pool: item.pool });
      const pool = await fixture.retrieval.retrieve();
      if (reversed) pool.items.reverse();
      const retrieval = { retrieve: async () => pool };
      const generation = new AnswerGenerationService(provider, fixture.prompts);
      const service = new AnswerService(
        retrieval,
        fixture.parent,
        generation,
        new AnswerCitationService(),
        observability,
        sourceAccess,
        undefined,
        decisionFlow({
          model: provider,
          prompts: fixture.prompts,
          parent: fixture.parent,
          retrieval,
          sourceAccess,
        }),
      );
      const record = { id: item.id, reversed };
      const before = meter?.snapshot().calls;
      const started = performance.now();
      try {
        const result = await service.answer(
          { question: item.question, topK: 5 },
          fixture.user,
        );
        record.result = result;
        answeredRequests++;
      } catch (error) {
        record.error = modelFailure(error);
        if (error instanceof AnswerFailure) record.error.code = error.code;
      }
      record.elapsedMs = Math.round(performance.now() - started);
      if (meter) record.calls = meter.snapshot().calls - before;
      record.input = pool.items.map(({ documentId }) => ({
        documentId,
        key: docs.get(documentId).key,
      }));
      await save((reversed ? 'reverse-' : 'case-') + item.id + '.json', record);
      report.records.push(record);
      console.log(
        JSON.stringify({
          id: item.id,
          reversed,
          status: record.result?.status,
          calls: record.calls,
          ...(record.error && { error: record.error }),
        }),
      );
    }
    report.status =
      meter?.snapshot().stopReason ||
      (answeredRequests
        ? 'collected-requires-semantic-review'
        : 'no-scorable-responses');
  } catch (error) {
    report.status = 'failed-setup-or-archive';
    throw Object.assign(new Error(report.status), {
      cause: { name: error.name },
    });
  } finally {
    globalThis.fetch = originalFetch;
    report.budget = meter?.snapshot() ?? { externalCalls: 0 };
    await save('report.json', report);
    console.log(
      JSON.stringify({
        status: report.status,
        records: report.records.length,
        budget: report.budget,
      }),
    );
    if (report.status !== 'collected-requires-semantic-review')
      process.exitCode = 1;
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
