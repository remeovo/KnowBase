const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { ConfigService } = require('@nestjs/config');
const { newArchive } = require('../ingestion/assessment/archive.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
const {
  evaluationTransport,
} = require('../ingestion/answer-output/evaluation-transport.cjs');
const { load } = require('../ingestion/runtime.cjs');
const { cases } = require('./cases.cjs');

const plan = {
  model: 'deepseek-flash',
  repeats: 1,
  maxCalls: 2,
  maxTokens: 12000,
};

function composeCase(item, model) {
  const { WikiDraftComposer } = load('wiki/wiki-draft-composer.js');
  const { runWithAnswerDeadline } = load('answer/answer-execution.js');
  const sources = item.excerpts.map((_, chunkIndex) => ({
    documentId: '10000000-0000-4000-8000-000000000001',
    reference: {
      version: 1,
      contentId: '10000000-0000-4000-8000-000000000002',
      generation: '10000000-0000-4000-8000-000000000003',
      chunkIndex,
    },
  }));
  const composer = new WikiDraftComposer(
    {
      read: async ({ reference }) => ({
        excerpt: item.excerpts[reference.chunkIndex],
      }),
    },
    { reserve: async () => {} },
    model,
  );
  return runWithAnswerDeadline((execution) =>
    composer.compose(
      { title: item.title, sources },
      { id: 'wiki-quality-fixture' },
      execution,
    ),
  );
}

async function previewCases() {
  const { ANSWER_MODEL_MAX_OUTPUT_TOKENS } = load('answer/answer-budget.js');
  const preview = [];
  for (const item of cases) {
    await composeCase(item, {
      generate: async (prompt) => {
        const promptBytes = Buffer.byteLength(
          JSON.stringify([{ role: 'user', content: prompt }]),
          'utf8',
        );
        preview.push({
          id: item.id,
          promptBytes,
          promptSha256: createHash('sha256').update(prompt).digest('hex'),
          outputLimit: ANSWER_MODEL_MAX_OUTPUT_TOKENS,
          reservationEstimate:
            promptBytes + ANSWER_MODEL_MAX_OUTPUT_TOKENS + 256,
          review: item.review,
        });
        return JSON.stringify([
          {
            heading: '仅预览',
            text: '这是占位，无实际模型调用。',
            citations: [1],
          },
        ]);
      },
    });
  }
  assert.ok(preview.length <= plan.maxCalls);
  assert.ok(
    preview.reduce((total, item) => total + item.reservationEstimate, 0) <=
      plan.maxTokens,
  );
  return { ...plan, cases: preview };
}

async function runWikiQuality(
  output,
  { execute = false, configFile, fetcher = globalThis.fetch } = {},
) {
  const preview = await previewCases();
  const save = await newArchive(output);
  const planFile = await save('plan.json', preview);
  const budget = requestBudget(plan);
  const report = {
    status: 'plan-only-no-model-calls',
    plan: planFile,
    records: [],
  };
  const originalFetch = globalThis.fetch;
  try {
    if (execute) {
      report.status = 'blocked-model-configuration';
      const config = configFile
        ? parseEnv(await readFile(configFile, 'utf8'))
        : {};
      const apiKey = config.DEEPSEEK_API_KEY?.trim();
      if (apiKey) {
        const baseURL = config.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        const { DeepSeekChatModelService } = load(
          'answer/deepseek-chat-model.service.js',
        );
        const model = new DeepSeekChatModelService(
          new ConfigService({
            DEEPSEEK_API_KEY: apiKey,
            DEEPSEEK_BASE_URL: baseURL,
            DEEPSEEK_MODEL: plan.model,
          }),
        );
        globalThis.fetch = evaluationTransport({
          baseURL,
          budget,
          output: path.join(output, 'telemetry.jsonl'),
          fetcher,
        });
        report.status = 'collecting';
        for (const item of cases) {
          const draft = await composeCase(item, model);
          if (budget.snapshot().stopReason) break;
          const sections = draft.sections.map(
            ({ heading, text, citations }) => ({
              heading,
              text,
              citations: citations.map(
                ({ reference }) => reference.chunkIndex + 1,
              ),
            }),
          );
          const artifact = await save(`${item.id}.json`, {
            title: item.title,
            excerpts: item.excerpts,
            sections,
          });
          report.records.push({ id: item.id, ...artifact });
        }
        report.status = budget.snapshot().stopReason
          ? 'stopped-evaluation-budget'
          : 'collected-awaiting-human-review';
      }
    }
  } catch {
    if (report.status === 'collecting')
      report.status = budget.snapshot().stopReason
        ? 'stopped-evaluation-budget'
        : 'failed-draft-or-archive';
  } finally {
    globalThis.fetch = originalFetch;
  }
  report.budget = budget.snapshot();
  await save('report.json', report);
  return report;
}

if (require.main === module) {
  const [output, ...args] = process.argv.slice(2);
  assert.ok(
    output &&
      (args.length === 0 || (args.length === 1 && args[0] === '--execute')),
    'Usage: run.cjs <new-output-directory> [--execute]',
  );
  runWikiQuality(output, {
    execute: args.includes('--execute'),
    configFile: process.env.QUALITY_RUNTIME_ENV_FILE,
  }).then(
    (report) => {
      console.log(
        JSON.stringify({
          status: report.status,
          calls: report.budget.calls,
          records: report.records.length,
        }),
      );
      if (
        ![
          'plan-only-no-model-calls',
          'collected-awaiting-human-review',
        ].includes(report.status)
      )
        process.exitCode = 1;
    },
    () => {
      console.error('Wiki evaluation could not prepare or archive the run.');
      process.exitCode = 1;
    },
  );
}

module.exports = { runWikiQuality };
