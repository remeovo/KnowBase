const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { policy: balancedPolicy } = require('./balanced-endpoint-probe.cjs');
const {
  GraphEnvironment,
  preflight,
  prepareActors,
  publish,
} = require('./retrieve.cjs');
const {
  readIndexedEvidence,
  evaluateEndpointCases,
  diagnoseMiss,
} = require('./holdout.cjs');
const {
  readPublicManifest,
  readFullPublicManifest,
  loadPublicWorkflows,
  summarizeScreen,
} = require('./public-workflow-screen.cjs');
const {
  collectWidePass,
  summarizeWideWindow,
} = require('./public-workflow-wide.cjs');

async function run(output, schema, mode) {
  assert.match(schema, /^graph-public-workflows-v[123]$/u);
  assert.ok(
    mode === undefined ||
      (schema.endsWith('-v3') &&
        [
          '--legacy-graph',
          '--split-graph',
          '--wide-text',
          '--balanced-text',
        ].includes(mode)),
  );
  const split = mode === '--split-graph';
  const balanced = mode === '--balanced-text';
  const withGraph = mode === '--legacy-graph' || split;
  const compareWide = mode === '--wide-text' || withGraph;
  const buildWaitMinutes = split
    ? Number(process.env.M8_KG_BUILD_WAIT_MINUTES ?? '15')
    : undefined;
  if (split)
    assert.ok(
      Number.isInteger(buildWaitMinutes) &&
        buildWaitMinutes >= 1 &&
        buildWaitMinutes <= 60,
      'M8_KG_BUILD_WAIT_MINUTES must be an integer from 1 to 60',
    );
  const read = (name) =>
    fs.readFile(
      path.resolve(__dirname, '../../../../benchmarks', name, 'corpus.json'),
    );
  const base = await read('graph-public-workflows-v1');
  const extra = schema.endsWith('-v1')
    ? undefined
    : await read('graph-public-workflows-v2');
  const full = schema.endsWith('-v3') ? await read(schema) : undefined;
  const fixture = await loadPublicWorkflows(
    full
      ? readFullPublicManifest(base, extra, full)
      : readPublicManifest(base, extra),
  );
  await preflight();
  const compiled = await fingerprint(path.resolve(__dirname, '../../dist/src'));
  await fs.mkdir(output, { mode: 0o700 });
  const env = new GraphEnvironment(
    'graph-ab-v1',
    split ? mode : full && !withGraph ? '--endpoint-recall' : undefined,
  );
  env.applicationEnvironment.M8_ENDPOINT_PROBE = 'true';
  env.applicationEnvironment.M8_BALANCED_ENDPOINT_PROBE = String(balanced);
  const scoringFixture = balanced
    ? { ...fixture, topK: fixture.topK * 2 }
    : fixture;
  const audit = [[], []];
  if (split)
    Object.assign(env.applicationEnvironment, {
      RABBITMQ_PREFETCH: '1',
      OLLAMA_KG_TEMPERATURE: '0',
      OLLAMA_KG_SEED: '42',
    });
  const report = {
    schema: fixture.schema,
    sourceCommit: fixture.sourceCommit,
    fixtureSha256: createHash('sha256')
      .update(full ?? extra ?? base)
      .digest('hex'),
    ...(extra && { baseFixtureSha256: fixture.baseFixtureSha256 }),
    ...(full && { expansionFixtureSha256: fixture.expansionFixtureSha256 }),
    compiled: compiled.sha256,
    topK: scoringFixture.topK,
    ...(balanced && { textControl: balancedPolicy }),
    ...(withGraph && {
      graphBuild: {
        splitOnOverflow:
          env.applicationEnvironment.OLLAMA_KG_SPLIT_ON_OVERFLOW === 'true',
        proseOnly: env.applicationEnvironment.OLLAMA_KG_PROSE_ONLY === 'true',
        maxOutputTokens: Number(
          env.applicationEnvironment.OLLAMA_KG_MAX_OUTPUT_TOKENS,
        ),
        requestTimeoutMs: Number(
          env.applicationEnvironment.OLLAMA_KG_TIMEOUT_MS,
        ),
        ...(split && {
          prefetch: 1,
          temperature: 0,
          seed: 42,
          buildWaitMinutes,
        }),
      },
    }),
    diagnostic: withGraph
      ? split
        ? 'full-pages-split-graph-strict'
        : 'full-pages-legacy-graph-strict'
      : balanced
        ? 'full-pages-balanced-text-no-kg'
        : full
          ? 'full-pages-hybrid-no-kg'
          : 'baseline-and-text-only',
    releaseEligible: false,
    paidCalls: 0,
    complete: false,
    passes: [[], []],
    ...(compareWide && { wideTopK: fixture.topK * 2, widePasses: [[], []] }),
    events: [],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, 'screen.private.json'),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
  let indexingStarted;
  try {
    await env.start(output);
    const actors = await prepareActors(env, report.events);
    const recordGraphFailures = (failures) => {
      report.graphFailures = failures;
    };
    indexingStarted = performance.now();
    const titles = await publish(
      actors,
      fixture,
      env,
      full && !withGraph ? undefined : recordGraphFailures,
      {
        stopOnOutputLimit: withGraph,
        graphWaitMs: split ? buildWaitMinutes * 60000 : undefined,
        onIndexProgress: async (snapshot) => {
          report.indexProgress = snapshot;
          await save();
        },
      },
    );
    report.publishAndIndexMs = Math.round(performance.now() - indexingStarted);
    if (full) {
      const [kg] = await env.source.query(
        "SELECT count(*)::int AS total FROM kh_index_head WHERE document_id=ANY($1::uuid[]) AND pipeline='kg' AND NOT deleted",
        [Object.keys(titles)],
      );
      assert.equal(
        kg.total,
        withGraph ? Object.keys(titles).length : 0,
        'Unexpected active KG batches for the full-page screen',
      );
      report.activeKg = kg.total;
    }
    if (withGraph) {
      const { records } = await env.graph.executeQuery(
        'MATCH ()-[edge]->() WHERE type(edge) IN $types RETURN type(edge) AS kind, count(edge) AS total',
        { types: ['RELATED_TO', 'KB_ROUTE'] },
      );
      report.graphEdges = Object.assign(
        { RELATED_TO: 0, KB_ROUTE: 0 },
        Object.fromEntries(
          records.map((record) => [
            record.get('kind'),
            record.get('total').toNumber(),
          ]),
        ),
      );
    }
    const { coverage: indexed, chunks } = await readIndexedEvidence(
      env,
      titles,
      fixture.cases,
    );
    report.indexedChunks = chunks;
    report.documents = Object.keys(titles).length;
    for (const [pass, rows] of report.passes.entries()) {
      await evaluateEndpointCases(
        env,
        scoringFixture,
        titles,
        indexed,
        actors,
        rows,
        save,
        balanced
          ? {
              async capture(id, windows) {
                audit[pass].push({ id, ...windows });
                await fs.writeFile(
                  path.join(output, 'evidence-windows.private.json'),
                  JSON.stringify(audit, null, 2),
                  { mode: 0o600 },
                );
              },
            }
          : undefined,
      );
      if (compareWide)
        await collectWidePass(
          env,
          fixture,
          titles,
          actors,
          report.widePasses[pass],
          save,
        );
    }
    report.summary = summarizeScreen(fixture.cases, ...report.passes);
    if (compareWide) {
      report.wideSummary = summarizeWideWindow(
        fixture.cases,
        report.passes,
        report.widePasses,
        report.summary.unresolvedBoth,
      );
    } else if (extra && !balanced) {
      report.missDiagnostics = {};
      const forbidden = new Set(
        Object.keys(titles).filter((id) =>
          fixture.restricted.includes(titles[id]),
        ),
      );
      for (const item of fixture.cases.filter(({ id }) =>
        report.summary.unresolvedBoth.includes(id),
      )) {
        report.missDiagnostics[item.id] = await diagnoseMiss(
          env,
          item,
          titles,
          fixture.topK,
          forbidden,
        );
        await save();
      }
    }
    report.complete = true;
  } catch (error) {
    if (withGraph && report.graphFailures?.length)
      report.status = split
        ? 'blocked-split-kg-build'
        : 'blocked-legacy-kg-build';
    else if (
      split &&
      error.message === 'Timed out: active RAG and graph generations' &&
      !error.cause
    )
      report.status = 'incomplete-kg-build-window';
    throw error;
  } finally {
    if (indexingStarted !== undefined)
      report.publishAndIndexMs ??= Math.round(
        performance.now() - indexingStarted,
      );
    await env.close();
    report.cleaned = (await env.compose('ps', '-aq')).length === 0;
    await save();
    assert.equal(report.cleaned, true);
  }
  console.log(JSON.stringify(report.summary, null, 2));
}

assert.ok(
  [3, 4, 5].includes(process.argv.length),
  'Expected a new output directory, optional corpus and graph mode',
);
run(
  path.resolve(process.argv[2]),
  process.argv[3] ?? 'graph-public-workflows-v1',
  process.argv[4],
).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
