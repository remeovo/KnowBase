// No model inference. Re-run final services using the exact saved response sequence.
const fs = require('node:fs/promises'),
  path = require('node:path'),
  assert = require('node:assert/strict'),
  { createHash } = require('node:crypto');
const {
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
async function replay(input, output) {
  const bytes = await fs.readFile(path.join(input, 'report.private.json'));
  const saved = JSON.parse(bytes);
  const events = (
    await fs.readFile(path.join(input, 'telemetry.private.jsonl'), 'utf8')
  )
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
  const outputs = events.map((x) => x.response.choices[0].message.content);
  let offset = 0;
  for (const record of saved.records) {
    let calls = 0,
      queries = 0,
      publications = 0;
    const replies = outputs.slice(offset, offset + record.actualCalls);
    offset += record.actualCalls;
    const model = {
      generate: async () => {
        assert.ok(calls < replies.length, 'Unplanned model call');
        return replies[calls++];
      },
    };
    const retrieval = {
      retrieve: async (q) => {
        const row = record.retrievals[queries++];
        assert.ok(row);
        assert.equal(q, row.query);
        return { items: row.items, graphUsed: false };
      },
    };
    const prompts = new (load(
      'answer/answer-prompt.service.js',
    ).AnswerPromptService)();
    const parent = new (load(
      'answer/answer-parent-context.service.js',
    ).AnswerParentContextService)(
      new (load('answer/answer-context.service.js').AnswerContextService)(
        prompts,
      ),
      { neighbors: async () => [], validate: async () => {} },
    );
    const sourceAccess = {
      watch: async () => ({
        close() {},
        publish: async (send) => {
          publications++;
          send();
        },
      }),
    };
    const service = new (load('answer/answer.service.js').AnswerService)(
      retrieval,
      parent,
      new (load(
        'answer/answer-generation.service.js',
      ).AnswerGenerationService)(model, prompts),
      new (load(
        'answer/answer-citation.service.js',
      ).AnswerCitationService)(),
      {
        startAnswerTrace: () => ({}),
        recordRetrieval() {},
        recordGrounding() {},
        recordGeneration() {},
        completeAnswer() {},
        failAnswer() {},
      },
      sourceAccess,
      record.variant === 'refinement'
        ? new (load(
            'answer/answer-query-refinement.service.js',
          ).AnswerQueryRefinementService)(model)
        : undefined,
      record.variant === 'decision'
        ? require('./runtime.cjs').decisionFlow({
            model,
            prompts,
            parent,
            retrieval,
            sourceAccess,
          })
        : undefined,
    );
    assert.deepEqual(
      await service.answer(
        { question: record.result.question, topK: 5 },
        { id: 'replay', role: 'ADMIN' },
      ),
      record.result,
    );
    assert.equal(calls, record.actualCalls);
    assert.equal(queries, record.retrievals.length);
    assert.equal(publications, 1);
  }
  assert.equal(offset, outputs.length);
  const result = {
    schema: 'decision-saved-replay-v1',
    positions: saved.records.length,
    savedResponses: offset,
    identicalResults: true,
    sameQueriesAndCallCounts: true,
    exactlyOncePublication: true,
    paidCalls: 0,
    sourceReportSha256: createHash('sha256').update(bytes).digest('hex'),
    scope:
      'Saved-output replay with persistence fakes, not an independent generation or semantic evaluation.',
  };
  await fs.mkdir(output, { recursive: false });
  await fs.writeFile(
    path.join(output, 'report.json'),
    JSON.stringify(result, null, 2),
  );
  return result;
}
if (require.main === module)
  replay(process.argv[2], process.argv[3])
    .then((x) => console.log(JSON.stringify(x)))
    .catch(() => {
      console.error('Decision replay failed');
      process.exitCode = 1;
    });
module.exports = { replay };
