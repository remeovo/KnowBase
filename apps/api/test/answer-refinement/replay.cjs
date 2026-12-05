// Saved output replay is a source-change check, never counted as new inference.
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
  const telemetry = await fs.readFile(
    path.join(input, 'telemetry.private.jsonl'),
  );
  const replies = telemetry
    .toString()
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x).response.choices[0].message.content);
  const prompt = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  let offset = 0;
  for (const record of saved.records) {
    let calls = 0,
      searches = 0,
      publications = 0;
    const outputs = replies.slice(offset, offset + record.actualCalls);
    offset += record.actualCalls;
    const model = {
      generate: async () => {
        assert.ok(calls < outputs.length, 'Unexpected extra generation');
        return outputs[calls++];
      },
    };
    const retrieval = {
      retrieve: async (query) => {
        const next = record.retrievals[searches++];
        assert.ok(next, 'Unexpected extra retrieval');
        assert.equal(query, next.query);
        return { items: next.items, graphUsed: false };
      },
    };
    const context = new (load(
      'answer/answer-parent-context.service.js',
    ).AnswerParentContextService)(
      new (load('answer/answer-context.service.js').AnswerContextService)(
        prompt,
      ),
      { neighbors: async () => [], validate: async () => {} },
    );
    const service = new (load('answer/answer.service.js').AnswerService)(
      retrieval,
      context,
      new (load(
        'answer/answer-generation.service.js',
      ).AnswerGenerationService)(model, prompt),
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
      {
        watch: async () => ({
          close() {},
          publish: async (send) => {
            publications++;
            send();
          },
        }),
      },
      record.variant === 'refinement'
        ? new (load(
            'answer/answer-query-refinement.service.js',
          ).AnswerQueryRefinementService)(model)
        : undefined,
    );
    const result = await service.answer(
      { question: record.result.question, topK: 5 },
      { id: 'saved-replay', role: 'ADMIN' },
    );
    assert.deepEqual(result, record.result);
    assert.equal(calls, record.actualCalls);
    assert.equal(searches, record.retrievals.length);
    assert.equal(publications, 1);
  }
  assert.equal(offset, replies.length);
  const summary = {
    schema: 'm6-refinement-saved-replay-v1',
    positions: saved.records.length,
    savedModelOutputs: offset,
    identicalResults: true,
    sameQueriesAndCallCounts: true,
    publicationOnce: true,
    paidCalls: 0,
    sourceReportSha256: createHash('sha256').update(bytes).digest('hex'),
    scope:
      'Saved real-model response and retrieval replay against final services with source persistence fakes; not fresh inference or an independent quality evaluation.',
  };
  await fs.mkdir(output, { recursive: false });
  await fs.writeFile(
    path.join(output, 'report.json'),
    JSON.stringify(summary, null, 2),
  );
  return summary;
}
if (require.main === module)
  replay(process.argv[2], process.argv[3])
    .then((r) => console.log(JSON.stringify(r)))
    .catch(() => {
      console.error('Saved refinement replay failed');
      process.exitCode = 1;
    });
module.exports = { replay };
