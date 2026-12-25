const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { readIndexedEvidence } = require('./holdout.cjs');
const { digest } = require('./public-independent-fixture.cjs');
const { addCapacityGraph, capacity } = require('./declared-route-capacity.cjs');
const {
  endpointTextPolicy,
  retrieveEndpointText,
} = require('./declared-route-endpoint-text.cjs');
const {
  loadFullSources,
  normalizeEvidenceSource,
} = require('./declared-route-sources.cjs');
const {
  GraphEnvironment,
  preflight,
  prepareActors,
  publish,
} = require('./retrieve.cjs');
const {
  extendPilot,
  preparePilot,
  routeControls,
  proof,
  coverage,
  checkHops,
  originalReadback,
  latency,
  gate,
  limits,
} = require('./declared-route-pilot.cjs');

const fixture = path.resolve(
  __dirname,
  '../../../../benchmarks/graph-declared-route-pilot-v1/corpus.json',
);
const extensionFile = path.resolve(
  __dirname,
  '../../../../benchmarks/graph-declared-route-pilot-v2/extension.json',
);
const route = (query) => '/graph/route?' + new URLSearchParams(query);
const source = (documentId, reference) =>
  `/documents/${documentId}/source?${new URLSearchParams(reference)}`;

async function time(run) {
  const start = performance.now();
  const value = await run();
  return { value, ms: Math.round(performance.now() - start) };
}

function textRuns(flow, { actors, data, endpointText, signal }) {
  const search = (query) =>
    actors.reader('POST', '/search/hybrid', { query, topK: data.topK }, 201);
  return {
    baseline: () => time(() => search(flow.question)),
    text: () => time(() => search(`${flow.question} ${flow.textQualifier}`)),
    ...(endpointText && {
      endpointText: () =>
        time(() => retrieveEndpointText(flow, data.topK, search, signal)),
    }),
  };
}

async function measure(flow, context, round, includeGraph = true) {
  const { env, actors, titles, data, signal } = context;
  const read = (actor, ...request) => {
    signal?.throwIfAborted();
    return actor(...request);
  };
  const runs = textRuns(flow, context);
  if (includeGraph)
    runs.graph = () => time(() => actors.reader('GET', route(flow.request)));
  const measured = {};
  const order = round === 0 ? Object.keys(runs) : Object.keys(runs).reverse();
  for (const arm of order) measured[arm] = await read(runs[arm]);
  signal?.throwIfAborted();
  const answer = await env.probe('acceptance-reader', flow.question, data.topK);
  const scoreText = (arm) =>
    coverage(flow, data.markup, measured[arm].value.items, titles);
  const text = {
    id: flow.id,
    baseline: scoreText('baseline'),
    text: scoreText('text'),
    ...(measured.endpointText && { endpointText: scoreText('endpointText') }),
    answerBaseline: coverage(flow, data.markup, answer.baseline.items, titles),
    queryMs: Object.fromEntries(order.map((arm) => [arm, measured[arm].ms])),
    existingAnswerWindowMs: Math.round(answer.baselineMs),
  };
  if (!includeGraph) return text;
  const graph = measured.graph.value;
  const exact = checkHops(flow, data.markup, graph, titles);
  const originals = [];
  const separateReferences = [];
  const readback = await time(async () => {
    if (!exact) return false;
    for (const hop of graph.hops) {
      const link = source(hop.documentId, hop.sourceReference);
      const proofLink = source(hop.documentId, hop.support.sourceReference);
      const body = await read(actors.reader, 'GET', link);
      const support =
        proofLink === link ? body : await read(actors.reader, 'GET', proofLink);
      const title = titles[hop.documentId];
      separateReferences.push(proofLink !== link);
      originals.push(
        originalReadback(data.markup[title].excerpt, hop.quote, body, support),
      );
      await read(actors.outsider, 'GET', link, undefined, 403);
      if (proofLink !== link)
        await read(actors.outsider, 'GET', proofLink, undefined, 403);
    }
    return (
      originals.length === flow.documents.length && originals.every(Boolean)
    );
  });
  const negative = [];
  for (const control of routeControls(flow.request)) {
    const result = await read(actors.reader, 'GET', route(control.request));
    negative.push({ name: control.name, hops: result.hops.length });
  }
  const hidden = await read(actors.outsider, 'GET', route(flow.request));
  negative.push({ name: 'other-team', hops: hidden.hops.length });
  return {
    ...text,
    graph: originals,
    exact,
    readback: readback.value,
    separateReferences,
    negative,
    falsePaths: negative.filter(({ hops }) => hops !== 0).length,
    sourceChecksMs: readback.ms,
  };
}

module.exports = { measure, measureLoad };

async function measureLoad(data, reader, titles, target = limits, signal) {
  const matrix = data.flows.flatMap((flow) => [
    { flow, query: flow.request },
    { flow: null, query: routeControls(flow.request)[0].request },
  ]);
  let failures = 0;
  const run = async (sample) => {
    const { flow, query } = matrix[sample % matrix.length];
    const { ms } = await time(async () => {
      try {
        const found = await reader('GET', route(query));
        if (
          flow
            ? !checkHops(flow, data.markup, found, titles)
            : found.hops.length !== 0
        )
          failures++;
      } catch {
        failures++;
      }
    });
    return ms;
  };
  const sequential = [];
  for (let index = 0; index < limits.sequentialRequests; index++) {
    signal?.throwIfAborted();
    sequential.push(await run(index));
  }
  const concurrent = [];
  let issued = 0;
  await Promise.all(
    Array.from({ length: target.concurrency }, async () => {
      while (issued < target.concurrentRequests && !signal?.aborted)
        concurrent.push(await run(issued++));
    }),
  );
  signal?.throwIfAborted();
  return {
    sequential: latency(sequential),
    concurrent: latency(concurrent),
    failures,
  };
}

async function run(output, fullSources, independent, endpointText) {
  const input = await fs.readFile(fixture);
  const extension = independent && (await fs.readFile(extensionFile));
  const corpus = JSON.parse(input);
  const { routeFacts } = load('pipeline/kg/route-facts.js');
  const data = preparePilot(
    extension ? extendPilot(corpus, JSON.parse(extension)) : corpus,
    routeFacts,
  );
  const upstream = fullSources && (await loadFullSources(data.markup));
  if (upstream) data.documents = upstream.documents;
  await preflight();
  const compiled = await fingerprint(path.resolve(__dirname, '../../dist/src'));
  const env = new GraphEnvironment(data.schema, '--split-graph');
  env.applicationEnvironment.API_HOST = '127.0.0.1';
  env.applicationEnvironment.GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED = 'true';
  env.applicationEnvironment.M8_DIRECTED_PROBE = 'false';
  await fs.mkdir(output, { mode: 0o700 });
  const report = {
    schema: data.schema,
    citationContract: 'declaration-and-source-v2',
    fixtureSha256: digest(input),
    ...(extension && { extensionSha256: digest(extension) }),
    build: compiled.sha256,
    sampleType: upstream
      ? 'full-public-sources-with-evaluation-only-declarations'
      : 'reviewed-public-excerpts-with-evaluation-only-declarations',
    ...(upstream && { upstreamSha256: upstream.upstreamSha256 }),
    ...(endpointText && { endpointTextPolicy }),
    paidCalls: 0,
    releaseEligible: false,
    complete: false,
    limits,
    events: [],
    passes: [[], []],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, 'declared-route.private.json'),
      JSON.stringify(report, null, 2) + '\n',
      { mode: 0o600 },
    );
  try {
    await env.start(output);
    const actors = await prepareActors(env, report.events);
    const publication = await time(() =>
      publish(
        actors,
        data,
        env,
        (failures) => {
          report.indexFailures = failures;
        },
        {
          graphWaitMs: independent ? 480000 : upstream ? 360000 : 180000,
          stopOnOutputLimit: true,
          onIndexProgress: async (progress) => {
            report.indexProgress = progress;
            await save();
          },
        },
      ),
    );
    const titles = publication.value;
    report.publishAndIndexMs = publication.ms;
    report.indexed = await readIndexedEvidence(
      env,
      titles,
      data.flows.map((flow) => ({
        id: flow.id,
        proof: proof(flow, data.markup),
      })),
      normalizeEvidenceSource,
    );
    assert.ok(
      Object.values(report.indexed.coverage).flat().every(Boolean),
      'Not all original excerpts reached the same active index',
    );
    for (let round = 0; round < report.passes.length; round++) {
      for (const flow of round === 0 ? data.flows : [...data.flows].reverse()) {
        const row = await measure(
          flow,
          { env, actors, titles, data, endpointText },
          round,
        );
        report.passes[round].push(row);
        await save();
      }
    }
    report.load = await measureLoad(data, actors.reader, titles);
    report.gates = gate(data.flows, report.passes, report.load, {
      endpointText,
    });
    if (independent) {
      report.independentGains = report.gates.gains.filter(
        (id) => id !== 'task-log-retention',
      );
      report.capacity = {
        limits: capacity,
        ...(await addCapacityGraph(env, data.flows)),
      };
      await save();
      report.capacity.load = await measureLoad(
        data,
        actors.reader,
        titles,
        capacity,
      );
      report.capacity.pass =
        report.capacity.load.failures === 0 &&
        report.capacity.load.concurrent.count === capacity.concurrentRequests &&
        report.capacity.load.concurrent.p95 <= capacity.concurrentP95Ms;
    }
    report.complete = true;
  } finally {
    try {
      await env.close();
      report.cleaned = (await env.compose('ps', '-aq')).length === 0;
    } finally {
      await save();
    }
  }
  assert.equal(report.cleaned, true);
  console.log(
    JSON.stringify(
      {
        gates: report.gates,
        load: report.load,
        ...(independent && {
          independentGains: report.independentGains,
          capacity: report.capacity,
        }),
      },
      null,
      2,
    ),
  );
}

if (require.main === module) {
  const [output, mode, control, extra] = process.argv.slice(2);
  assert.equal(
    !!output &&
      !extra &&
      (control === undefined ||
        (mode !== undefined && control === '--endpoint-text')) &&
      (mode === undefined ||
        ['--full-sources', '--independent'].includes(mode)),
    true,
    'Expected a new private output directory [--full-sources|--independent [--endpoint-text]]',
  );
  run(
    path.resolve(output),
    mode !== undefined,
    mode === '--independent',
    control === '--endpoint-text',
  ).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
