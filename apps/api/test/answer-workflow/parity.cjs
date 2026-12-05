const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
async function parity(output, answeredRefinement = false) {
  const commit = 'f61ce374eded803b0a6ef38e721c482e0ca34e64';
  const oldSource = process.env.M6_PREVIOUS_SOURCE
    ? await fs.readFile(process.env.M6_PREVIOUS_SOURCE, 'utf8')
    : execFileSync(
        'git',
        ['show', commit + ':apps/api/src/modules/answer/answer.service.ts'],
        { encoding: 'utf8' },
      );
  assert.equal(
    require('node:crypto').createHash('sha256').update(oldSource).digest('hex'),
    '5519dc906c1d9d4e81a7b88d2f178b51943af4dc441ad44eea46849534c079eb',
    'Frozen M5 service source mismatch',
  );
  const ts = apiRequire('typescript');
  const compiled = ts.transpileModule(oldSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2023,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
    },
  }).outputText;
  const filename = path.resolve(
    'apps/api/dist/src/modules/answer/previous-answer.service.js',
  );
  const previous = new Module(filename, module);
  previous.filename = filename;
  previous.paths = Module._nodeModulePaths(path.dirname(filename));
  previous._compile(compiled, filename);
  const old = previous.exports.AnswerService;
  const current = load('answer/answer.service.js').AnswerService;
  const records = JSON.parse(
    await fs.readFile(
      'reports/modernization-m5/production-docs-live/report.json',
    ),
  ).records;
  let checked = 0;
  for (const record of records) {
    if (answeredRefinement && record.result.status !== 'answered') continue;
    const run = async (Type, enableRefinement = false) => {
      let calls = 0,
        publications = 0,
        leasesClosed = 0;
      const prompts = new (load(
        'answer/answer-prompt.service.js',
      ).AnswerPromptService)();
      const model = {
        modelName: 'saved-output',
        generate: async () => {
          calls++;
          return record.result.attempts[0].output;
        },
      };
      const observability = {
        startAnswerTrace: () => ({}),
        recordRetrieval() {},
        recordGrounding() {},
        recordGeneration() {},
        completeAnswer() {},
        failAnswer() {},
      };
      const service = new Type(
        { retrieve: async () => ({ items: record.items, graphUsed: false }) },
        {
          build: () => ({
            items: record.items,
            prompt: record.result.attempts[0].prompt,
            promptBytes: record.promptBytes,
            selectionPolicy: 'upstream-ranked',
            omittedCount: 0,
          }),
        },
        new (load(
          'answer/answer-generation.service.js',
        ).AnswerGenerationService)(model, prompts),
        new (load('answer/answer-citation.service.js').AnswerCitationService)(),
        observability,
        {
          watch: async () => ({
            close: () => {
              leasesClosed++;
            },
            publish: async (send) => {
              publications++;
              send();
            },
          }),
        },
        enableRefinement
          ? new (load(
              'answer/answer-query-refinement.service.js',
            ).AnswerQueryRefinementService)(model)
          : undefined,
      );
      const result = await service.answer(
        { question: 'fixed replay', topK: 5 },
        { id: 'fixture' },
      );
      return { result, calls, publications, leasesClosed };
    };
    const a = await run(old),
      b = await run(current, answeredRefinement);
    assert.deepEqual(b, a);
    assert.equal(b.calls, 1);
    assert.equal(b.publications, 1);
    assert.equal(b.leasesClosed, 1);
    checked++;
  }
  const report = {
    schema: 'm6-sequential-graph-parity-v1',
    previousCommit: commit,
    positions: checked,
    identicalResults: true,
    sameModelCalls: true,
    samePublicationAndLeaseCleanup: true,
    paidCalls: 0,
    refinementEnabledForAnsweredReplay: answeredRefinement,
    scope:
      'Saved production-document output replay; actual previous service transpiled from Git versus current graph service with persistence fakes; not fresh inference.',
  };
  await fs.mkdir(output, { recursive: false });
  await fs.writeFile(
    path.join(output, 'report.json'),
    JSON.stringify(report, null, 2),
  );
  return report;
}
if (require.main === module)
  parity(process.argv[2], process.argv.includes('--answered-refinement'))
    .then((r) => console.log(JSON.stringify(r)))
    .catch(() => {
      console.error('Answer workflow parity failed');
      process.exitCode = 1;
    });
module.exports = { parity };
