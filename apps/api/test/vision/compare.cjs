// Paired development evaluation using real local OCR and a guarded Flash supplier.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const { ConfigService } = require('@nestjs/config');
const { load, parserRuntime } = require('../ingestion/runtime.cjs');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
const { providerRelay } = require('../model-gateway/provider-relay.cjs');
const { startGateway } = require('../model-gateway/environment.cjs');
const repo = path.resolve(__dirname, '../../../..');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const questions = require('../../../../benchmarks/vision-flash-v1/questions.json');
const source = () => fingerprint(path.join(repo, 'apps/api/src'));
const compiled = () => fingerprint(path.join(repo, 'apps/api/dist/src'));

async function prepare(values) {
  assert.equal(values.model, 'deepseek-flash', 'Only Flash is allowed');
  const ids = values.cases?.split(',') ?? [];
  assert.ok(
    ids.length && new Set(ids).size === ids.length,
    'Specify distinct case IDs',
  );
  const plan = {
    model: values.model,
    rounds: 1,
    caseIds: ids,
    maxCalls: Number(values['max-calls']),
    maxTokens: Number(values['max-tokens']),
    variants: values['vision-only'] ? ['vision-only'] : ['ocr', 'auto'],
    scope: values['vision-only']
      ? 'Frozen images, real local MinerU and visual evidence only. No answers, search or publication.'
      : 'Frozen images, real local MinerU and fixed parser-generated chunks. Answers generated through LiteLLM, without search or publication.',
  };
  requestBudget(plan);
  const fixtures = path.resolve(
    values.fixtures ?? path.join(repo, 'benchmarks/vision-flash-v1'),
  );
  const manifest = JSON.parse(
    await fs.readFile(path.join(fixtures, 'manifest.json')),
  );
  assert.equal(manifest.schema, 'vision-flash-prepared-v1');
  const cases = await Promise.all(
    ids.map(async (id) => {
      const gold = questions.cases.find((row) => row.id === id);
      const fixture = manifest.cases.find((row) => row.id === id);
      assert.ok(
        gold && fixture && fixture.image === `${id}.png`,
        'Unknown fixture',
      );
      const image = await fs.readFile(path.join(fixtures, fixture.image));
      assert.equal(hash(image), fixture.imageSha256);
      assert.ok(
        image.length > 0 && image.length <= 512000,
        'Image exceeds fixture budget',
      );
      return { id, image, gold };
    }),
  );
  plan.images = cases.map(({ id, image, gold }) => ({
    id,
    sha256: hash(image),
    bytes: image.length,
    gold,
  }));
  plan.source = await source();
  plan.compiled = await compiled();
  return { cases, plan };
}

async function evaluate(cases, settings, meter, report, save) {
  const config = new ConfigService(settings);
  const { VisionDescriptionAdapter } = load(
    'documents/parsing/vision/vision-description.adapter.js',
  );
  const { ImageSemanticEnricher } = load(
    'documents/parsing/vision/image-semantic-enricher.js',
  );
  const { MarkdownChunkerService } = load(
    'pipeline/chunk/markdown-chunker.service.js',
  );
  const { LiteLlmChatModelService } = load(
    'answer/litellm-chat-model.service.js',
  );
  const { AnswerPromptService } = load('answer/answer-prompt.service.js');
  const { AnswerGenerationService } = load(
    'answer/answer-generation.service.js',
  );
  const { runWithAnswerDeadline } = load('answer/answer-execution.js');
  const vision = new ImageSemanticEnricher(
    new VisionDescriptionAdapter(config),
  );
  const prompts = new AnswerPromptService();
  const generation = new AnswerGenerationService(
    new LiteLlmChatModelService(config),
    prompts,
  );
  const chunker = new MarkdownChunkerService(config);
  const { parser } = parserRuntime({ ...settings, IMAGE_ANALYSIS_MODE: 'ocr' });
  for (const { id, image, gold } of cases) {
    assert.equal(meter.snapshot().stopReason, null);
    const baseline = await parser.parse(image, id + '.png', id);
    assert.equal(baseline.provenance?.version, '4.2.3');
    const original = baseline.evidence?.find(
      (unit) => unit.id === 'original-image',
    );
    assert.ok(original?.objectKeys[0], 'Missing original image evidence');
    const enhanced = structuredClone(baseline);
    const row = { id, visionCalls: 0, ocr: baseline, answers: [] };
    report.rows.push(row);
    await save();
    const before = meter.snapshot().calls;
    await vision.enrich(
      enhanced,
      new Map([[original.objectKeys[0], { bytes: image, mime: 'image/png' }]]),
      undefined,
      '.png',
    );
    row.visionCalls = meter.snapshot().calls - before;
    row.enhanced = enhanced;
    await save();
    assert.equal(meter.snapshot().stopReason, null);
    const visual = enhanced.evidence.filter(
      (unit) => unit.data.representation === 'visual_description',
    );
    assert.equal(row.visionCalls, 1);
    assert.ok(visual.length <= 1);
    if (visual.length === 1) {
      assert.equal(visual[0].data.inputEvidenceId, original.id);
      assert.equal(visual[0].data.review, 'needs_review');
      assert.equal(enhanced.ready, false);
      assert.deepEqual(visual[0].objectKeys, original.objectKeys);
    } else {
      const retained = enhanced.evidence.find(
        (unit) => unit.id === original.id,
      );
      assert.equal(retained.data.semanticAnalysis, 'ocr_fallback');
      assert.equal(enhanced.markdown, baseline.markdown);
    }
    assert.ok(enhanced.markdown.startsWith(baseline.markdown));
    for (const unit of baseline.evidence) {
      const preserved = enhanced.evidence.find(
        (candidate) => candidate.id === unit.id,
      );
      assert.equal(preserved?.text, unit.text, 'OCR evidence changed');
    }
    if (report.plan.variants.includes('vision-only')) continue;
    for (const [variant, parsed] of [
      ['ocr', baseline],
      ['auto', enhanced],
    ]) {
      const chunks = await chunker.splitStructured(
        parsed.markdown,
        parsed.sections,
      );
      const items = chunks.map((chunk, index) => ({
        documentId: id,
        documentVersion: 1,
        chunkId: `${id}-${index}`,
        chunkIndex: index,
        title: id,
        content: chunk.content,
        sources: ['semantic'],
        score: 1,
        rerankScore: 1,
        keywordScore: null,
        semanticScore: 1,
        tags: [],
        category: null,
        team: null,
      }));
      const start = meter.snapshot().calls;
      const answer = await runWithAnswerDeadline(() =>
        generation.generate(prompts.build(gold.question, items), items),
      );
      row.answers.push({
        variant,
        items,
        answer,
        calls: meter.snapshot().calls - start,
      });
      await save();
      console.log(
        JSON.stringify({
          id,
          variant,
          status: answer.status,
          calls: meter.snapshot().calls - start,
        }),
      );
      assert.equal(meter.snapshot().stopReason, null);
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: 'boolean' },
      'vision-only': { type: 'boolean' },
      model: { type: 'string' },
      fixtures: { type: 'string' },
      cases: { type: 'string' },
      mineru: { type: 'string' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
      'gateway-config': { type: 'string' },
      'gateway-python': { type: 'string' },
    },
  });
  assert.equal(positionals.length, 1, 'Expected a new output directory');
  const { cases, plan } = await prepare(values);
  const output = path.resolve(positionals[0]);
  await fs.mkdir(output, { mode: 0o700 });
  await fs.writeFile(
    path.join(output, 'plan.json'),
    JSON.stringify(plan, null, 2),
    { mode: 0o600 },
  );
  if (!values.execute) {
    console.log(
      JSON.stringify({
        status: 'preview-no-model-calls',
        ...plan,
        source: plan.source.sha256,
        compiled: plan.compiled.sha256,
      }),
    );
    return;
  }
  const report = { plan, status: 'collecting', rows: [] };
  const meter = requestBudget(plan);
  const save = () =>
    fs.writeFile(
      path.join(output, 'report.private.json'),
      JSON.stringify({ ...report, budget: meter.snapshot() }, null, 2),
      { mode: 0o600 },
    );
  let relay, gateway;
  await save();
  try {
    const mineru = new URL(values.mineru);
    assert.ok(
      mineru.protocol === 'http:' && mineru.hostname === '127.0.0.1',
      'Evaluation requires local MinerU',
    );
    const credentials = JSON.parse(
      await fs.readFile(values['gateway-config'], 'utf8'),
    );
    relay = await providerRelay({
      baseURL: credentials.DEEPSEEK_BASE_URL,
      apiKey: credentials.DEEPSEEK_API_KEY,
      budget: meter,
      output: path.join(output, 'telemetry.private.jsonl'),
      fetcher: (url, options) =>
        fetch(url, {
          ...options,
          signal: AbortSignal.any([options.signal, AbortSignal.timeout(30000)]),
        }),
    });
    gateway = await startGateway({
      upstream: relay.baseURL,
      output,
      python: values['gateway-python'],
    });
    await evaluate(
      cases,
      {
        DOCUMENT_PARSER: 'mineru',
        MINERU_BASE_URL: mineru.href,
        MINERU_TIER: 'flash',
        MINERU_TIMEOUT_MS: 90000,
        IMAGE_ANALYSIS_MODE: 'auto',
        LITELLM_BASE_URL: gateway.origin + '/v1',
        LITELLM_API_KEY: gateway.key,
        LITELLM_MODEL: plan.model,
        VISION_MODEL: plan.model,
        VISION_MODEL_REVISION: 'deepseek-flash-evaluation',
      },
      meter,
      report,
      save,
    );
    assert.deepEqual(await source(), plan.source);
    assert.deepEqual(await compiled(), plan.compiled);
    report.status = 'collected-for-semantic-review';
  } catch (error) {
    report.status = 'stopped';
    report.error = {
      name: error.name,
      code: error.code,
      message: error.message.slice(0, 160),
    };
    process.exitCode = 1;
  } finally {
    const cleanup = await Promise.allSettled([
      gateway?.close(),
      relay?.close(),
    ]);
    report.cleaned = cleanup.every((result) => result.status === 'fulfilled');
    if (!report.cleaned) process.exitCode = 1;
    await save();
    console.log(
      JSON.stringify({
        status: report.status,
        rows: report.rows.length,
        budget: meter.snapshot(),
        error: report.error,
      }),
    );
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.name + ': ' + error.message.slice(0, 160));
    process.exitCode = 1;
  });
