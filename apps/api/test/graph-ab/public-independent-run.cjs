const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  GraphEnvironment,
  preflight,
  prepareActors,
  publish,
} = require('./retrieve.cjs');
const {
  readFullPublicManifest,
  loadPublicWorkflows,
} = require('./public-workflow-screen.cjs');
const { readIndexedEvidence } = require('./holdout.cjs');
const { scanPublicFacts } = require('./public-natural-candidates.cjs');
const {
  digest,
  verifyIndependentFixture,
} = require('./public-independent-fixture.cjs');
const { activePages } = require('./public-independent-index.cjs');
const { scoreCase } = require('./public-independent-replay.cjs');

const fixtureFile = (name) =>
  path.resolve(__dirname, '../../../../benchmarks', name, 'corpus.json');

async function run(output) {
  const fixtureBytes = await fs.readFile(
    fixtureFile('graph-public-independent-v1'),
  );
  const manifest = JSON.parse(fixtureBytes);
  const previous = await Promise.all(
    [1, 2, 3].map((version) =>
      fs.readFile(fixtureFile(`graph-public-workflows-v${version}`)),
    ),
  );
  verifyIndependentFixture(
    manifest,
    readFullPublicManifest(...previous),
    await fs.readFile(path.join(__dirname, 'public-natural-candidates.cjs')),
  );
  const fixture = await loadPublicWorkflows(manifest);
  await preflight();
  const compiled = await fingerprint(path.resolve(__dirname, '../../dist/src'));
  const { markdownBlocks } = load('ingestion/markdown-blocks.js');
  const { routeEndpoints } = load('graph/directed-route-evidence.service.js');
  const { AnswerPromptService } = load('answer/answer-prompt.service.js');
  const { ANSWER_PROMPT_MAX_BYTES } = load('answer/answer-budget.js');
  const prompt = new AnswerPromptService();
  const fits = (question, sources) =>
    Buffer.byteLength(prompt.repair(prompt.build(question, sources)), 'utf8') <=
    ANSWER_PROMPT_MAX_BYTES;
  const env = new GraphEnvironment('graph-ab-v1', '--split-graph');
  env.applicationEnvironment.M8_ENDPOINT_PROBE = 'false';
  env.applicationEnvironment.M8_BALANCED_ENDPOINT_PROBE = 'false';
  await fs.mkdir(output, { mode: 0o700 });
  const report = {
    schema: fixture.schema,
    fixtureSha256: digest(fixtureBytes),
    ruleSha256: manifest.ruleSha256,
    sourceCommit: manifest.sourceCommit,
    compiled: compiled.sha256,
    topK: fixture.topK,
    graphMode: 'split-graph',
    naturalMode: 'in-memory-candidate-replay',
    paidCalls: 0,
    releaseEligible: false,
    complete: false,
    events: [],
    passes: [[], []],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, 'screen.private.json'),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
  try {
    await env.start(output);
    const actors = await prepareActors(env, report.events);
    const started = performance.now();
    const titles = await publish(
      actors,
      fixture,
      env,
      (failures) => {
        report.graphFailures = failures;
      },
      {
        stopOnOutputLimit: true,
        onIndexProgress: async (snapshot) => {
          report.indexProgress = snapshot;
          await save();
        },
      },
    );
    report.publishAndIndexMs = Math.round(performance.now() - started);
    const indexed = await readIndexedEvidence(env, titles, fixture.cases);
    report.indexed = indexed;
    assert.ok(
      Object.values(indexed.coverage).flat().every(Boolean),
      'Frozen original evidence not locatable',
    );
    const pages = await activePages(env, manifest, fixture, titles);
    const forbidden = new Set(
      Object.keys(titles).filter((id) =>
        fixture.restricted.includes(titles[id]),
      ),
    );
    const facts = scanPublicFacts(pages, markdownBlocks);
    report.naturalFacts = facts.map(({ from, kind, to, source }) => ({
      from,
      kind,
      to,
      title: source.title,
      chunkIndex: source.chunkIndex,
    }));
    const controls = { pages, facts, markdownBlocks, routeEndpoints, fits };
    for (const rows of report.passes) {
      for (const item of fixture.cases) {
        const row = await scoreCase({
          env,
          item,
          fixture,
          titles,
          forbidden,
          controls,
          actors,
        });
        rows.push(row);
        await save();
        console.log(JSON.stringify(row));
      }
    }
    report.complete = true;
  } finally {
    try {
      await env.close();
      report.cleaned = (await env.compose('ps', '-aq')).length === 0;
    } finally {
      await save();
    }
    assert.equal(report.cleaned, true);
  }
}

if (require.main === module) {
  assert.equal(process.argv.length, 3, 'Expected a fresh output directory');
  run(path.resolve(process.argv[2])).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
