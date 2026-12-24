const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { covered } = require('./evidence.cjs');
const { readIndexedEvidence, verifyWithheld } = require('./holdout.cjs');
const { seedOracle, verifyOraclePath } = require('./oracle-routes.cjs');
const { digest } = require('./public-independent-fixture.cjs');
const { loadCurated } = require('./public-curated-fixture.cjs');
const {
  checkLifecycle,
  verifyReadback,
} = require('./public-curated-lifecycle.cjs');
const { curatedWindow } = require('./public-curated-window.cjs');
const { stageReviewed } = require('./public-curated-register.cjs');
const { loadReviewedHoldout } = require('./public-reviewed-holdout.cjs');
const {
  GraphEnvironment,
  preflight,
  prepareActors,
  publish,
} = require('./retrieve.cjs');

const root = path.resolve(__dirname, '../../../../benchmarks');
const source = (item) => item.sourceReference;

async function measure(
  item,
  { env, fixture, actors, titles, fits, restricted, reviewed },
) {
  const result = await env.probe(
    'acceptance-reader',
    item.question,
    fixture.topK,
  );
  const baseline = result.baseline.items;
  const text = result.textCandidate.items;
  const start = performance.now();
  const graph = curatedWindow(baseline, result.proved, (items) =>
    fits(item.question, items),
  );
  const contextMs = performance.now() - start;
  const hops = Object.hasOwn(fixture.workflows, item.id)
    ? fixture.workflows[item.id]
    : null;
  if (hops && !result.routeReadFailure && (!reviewed || result.proved.length)) {
    verifyOraclePath(
      fixture,
      hops,
      result.proved.slice(0, hops.length),
      titles,
    );
    if (reviewed) {
      const matching = Object.values(reviewed.profiles).find(
        ({ route }) =>
          route.length === hops.length &&
          route.every((id, index) => id === hops[index]),
      );
      assert.ok(matching, item.id);
      assert.deepEqual(
        result.proved
          .slice(hops.length)
          .flatMap((entry) =>
            entry.directedRouteQuotes.map((quote) => [
              titles[entry.documentId],
              quote,
            ]),
          ),
        matching.supports.map(({ document, quote }) => [document, quote]),
        item.id,
      );
    }
  }
  if (!hops && !fixture.sameEndpointControls.includes(item.id))
    assert.deepEqual(result.proved, [], item.id);
  for (const window of [baseline, text, graph]) {
    assert.equal(window.length, baseline.length, item.id);
    assert.ok(
      window.every((entry) => !restricted.has(entry.documentId)),
      item.id,
    );
    assert.ok(fits(item.question, window), item.id);
  }
  assert.ok(
    result.proved.every((entry) => !restricted.has(entry.documentId)),
    item.id,
  );
  const readback = new Map();
  const existing = new Set(baseline.map(({ chunkId }) => chunkId));
  for (const item of [...result.proved, ...text, ...graph]) {
    if (
      !source(item) ||
      (existing.has(item.chunkId) && !item.directedRouteQuotes?.length)
    )
      continue;
    readback.set(item.chunkId, item);
  }
  for (const entry of readback.values()) await verifyReadback(entry, actors);
  const coverage = (window) => covered(item.proof, window, titles);
  const row = {
    id: item.id,
    baseline: coverage(baseline),
    text: coverage(text),
    graph: coverage(graph),
    window: baseline.length,
    proved: result.proved.length,
    graphAdded: graph.filter(({ chunkId }) => !existing.has(chunkId)).length,
    graphMarked: graph.filter(
      ({ directedRouteQuotes }) => directedRouteQuotes?.length,
    ).length,
    wrongIntent: !hops && result.proved.length > 0,
    ...(reviewed && { reviewProfile: result.reviewProfile }),
    checkedSources: readback.size,
    baselineMs: Math.round(result.baselineMs),
    textExtraMs: Math.round(result.textExtraMs),
    graphExtraMs: Math.round(result.extraMs + contextMs),
    textRequests: result.textRequests,
    textFailure: result.textFailure,
    routeReadFailure: result.routeReadFailure,
  };
  if (item.withheldProof) {
    const control = await env.probe(
      'acceptance-outsider',
      item.question,
      fixture.topK,
    );
    row.restrictedText = await verifyWithheld(
      item,
      control,
      titles,
      actors.reader,
      actors.outsider,
    );
  }
  return row;
}

async function run(output, mode) {
  assert.ok(
    mode === undefined || ['--reviewed', '--source-holdout'].includes(mode),
  );
  const holdout = mode === '--source-holdout';
  const parent = await fs.readFile(
    path.join(root, 'graph-public-independent-v1/corpus.json'),
  );
  const overlay = await fs.readFile(
    path.join(
      root,
      holdout
        ? 'graph-public-reviewed-holdout-v1/corpus.json'
        : 'graph-public-curated-v1/overlay.json',
    ),
  );
  const { routeEndpoints } = load('graph/directed-route-evidence.service.js');
  const fixture = holdout
    ? await loadReviewedHoldout(
        JSON.parse(overlay),
        await fs.readFile(path.join(__dirname, 'public-curated-scope.cjs')),
      )
    : await loadCurated(parent, JSON.parse(overlay), routeEndpoints);
  const reviewBytes = holdout
    ? overlay
    : mode &&
      (await fs.readFile(
        path.join(root, 'graph-public-curated-v1/reviewed-support.json'),
      ));
  const reviewed = holdout
    ? fixture.reviewed
    : reviewBytes && JSON.parse(reviewBytes);
  await preflight();
  const compiled = await fingerprint(path.resolve(__dirname, '../../dist/src'));
  const { AnswerPromptService } = load('answer/answer-prompt.service.js');
  const { ANSWER_PROMPT_MAX_BYTES } = load('answer/answer-budget.js');
  const prompt = new AnswerPromptService();
  const fits = (question, items) =>
    Buffer.byteLength(prompt.repair(prompt.build(question, items))) <=
    ANSWER_PROMPT_MAX_BYTES;
  const env = new GraphEnvironment(fixture.schema, '--split-graph');
  env.applicationEnvironment.M8_CURATED_ROUTE_PROBE = 'true';
  env.applicationEnvironment.M8_CURATED_SCOPE_PROBE = String(!!reviewed);
  env.applicationEnvironment.M8_BALANCED_ENDPOINT_PROBE = 'true';
  await fs.mkdir(output, { mode: 0o700 });
  const report = {
    schema: fixture.schema,
    fixtureSha256: digest(overlay),
    ...(!holdout && { parentSha256: digest(parent) }),
    ...(reviewed && { reviewedSha256: digest(reviewBytes) }),
    build: compiled.sha256,
    paidCalls: 0,
    releaseEligible: false,
    complete: false,
    events: [],
    passes: [[], []],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, 'curated.private.json'),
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
        onIndexProgress: async (progress) => {
          report.indexProgress = progress;
          await save();
        },
      },
    );
    report.publishAndIndexMs = Math.round(performance.now() - started);
    report.indexed = await readIndexedEvidence(env, titles, fixture.cases);
    assert.ok(Object.values(report.indexed.coverage).flat().every(Boolean));
    if (reviewed)
      report.reviewed = await stageReviewed(
        env,
        titles,
        fixture.routes,
        reviewed,
      );
    else
      report.curatedEdges = await seedOracle(env, titles, fixture, 'curated');
    const restricted = new Set(
      Object.keys(titles).filter((id) =>
        fixture.restricted.includes(titles[id]),
      ),
    );
    for (const rows of report.passes) {
      for (const item of fixture.cases) {
        const row = await measure(item, {
          env,
          fixture,
          actors,
          titles,
          fits,
          restricted,
          reviewed,
        });
        rows.push(row);
        await save();
        console.log(JSON.stringify(row));
      }
    }
    if (!holdout) {
      report.lifecycle = {};
      await checkLifecycle(
        env,
        fixture,
        fixture.cases.find(({ id }) => id === 'apply-rollout-owner-field'),
        actors,
        async (checks) => {
          Object.assign(report.lifecycle, checks);
          await save();
        },
      );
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
  assert.ok(
    [3, 4].includes(process.argv.length),
    'Expected a fresh output directory and optional --reviewed or --source-holdout',
  );
  run(path.resolve(process.argv[2]), process.argv[3]).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
