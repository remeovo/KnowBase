const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { readIndexedEvidence } = require('./holdout.cjs');
const { endpointTextPolicy } = require('./declared-route-endpoint-text.cjs');
const { preflight, prepareActors, publish } = require('./retrieve.cjs');
const {
  PrivateGraphEnvironment,
  localComposeEnvironment,
} = require('./declared-route-business-environment.cjs');
const { loadBusiness } = require('./declared-route-business-fixture.cjs');
const { compareSnapshots } = require('./declared-route-business-gate.cjs');
const { measureDiscovery } = require('./declared-route-business-discovery.cjs');
const { latency, limits, proof } = require('./declared-route-pilot.cjs');
const { measure, measureLoad } = require('./declared-route-pilot-run.cjs');
const { normalizeEvidenceSource } = require('./declared-route-sources.cjs');

async function assertOutsideCheckout(directory) {
  for (let current = directory; ; current = path.dirname(current)) {
    const repository = await fs
      .lstat(path.join(current, '.git'))
      .catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
    assert.ok(!repository, 'Use private paths outside Git checkouts');
    if (path.dirname(current) === current) return;
  }
}

async function runSnapshot(
  root,
  data,
  composeEnvironment,
  checkpoint,
  name,
  signal,
  evidenceOnly,
) {
  signal?.throwIfAborted();
  const hasRoutes = name === 'candidate';
  const snapshot = path.join(root, name);
  await fs.mkdir(snapshot, { mode: 0o700 });
  const env = new PrivateGraphEnvironment(
    snapshot,
    hasRoutes,
    composeEnvironment,
  );
  const section = {
    project: env.project,
    phase: 'start',
    passes: [[], []],
    cleaned: false,
  };
  const stage = async (phase) => {
    signal?.throwIfAborted();
    section.phase = phase;
    await checkpoint(section);
    signal?.throwIfAborted();
  };
  let startedStack = false;
  try {
    await stage('start');
    startedStack = true;
    await env.start(snapshot);
    await stage('index');
    const actors = await prepareActors(env, []);
    const upload = { ...data, documents: hasRoutes ? data.marked : data.clean };
    const started = performance.now();
    const titles = await publish(
      actors,
      upload,
      env,
      (failures) => {
        section.indexFailures = failures.map(({ reason }) => reason);
      },
      {
        graphWaitMs: 480000,
        stopOnOutputLimit: true,
        signal,
        onIndexProgress: async (progress) => {
          section.index = progress;
          await checkpoint(section);
        },
      },
    );
    section.publishAndIndexMs = Math.round(performance.now() - started);
    const evidence = await readIndexedEvidence(
      env,
      titles,
      data.flows.map((flow) => ({
        id: flow.id,
        proof: proof(flow, data.markup),
      })),
      normalizeEvidenceSource,
    );
    assert.ok(
      Object.values(evidence.coverage).flat().every(Boolean),
      'Incomplete active source index',
    );
    section.chunks = evidence.chunks;
    await stage('measure');
    for (let round = 0; round < 2; round++) {
      for (const flow of round === 0 ? data.flows : [...data.flows].reverse()) {
        const row = await measure(
          flow,
          { env, actors, titles, data, signal, endpointText: true },
          round,
          hasRoutes,
        );
        if (hasRoutes)
          row.discovery = await measureDiscovery(flow, {
            actors,
            titles,
            markup: data.markup,
            signal,
          });
        section.passes[round].push(row);
        await checkpoint(section);
      }
    }
    if (hasRoutes && !evidenceOnly) {
      await stage('load');
      section.load = await measureLoad(
        data,
        actors.reader,
        titles,
        limits,
        signal,
      );
    }
    await stage('complete');
  } finally {
    try {
      if (startedStack) {
        await env.close();
        section.cleaned = await env.verifyCleaned();
        assert.ok(section.cleaned, 'Isolated Docker resources remain');
        if (section.phase === 'complete' || signal?.aborted)
          await fs.rm(path.join(snapshot, 'api.log'), { force: true });
      }
    } finally {
      await checkpoint(section);
    }
  }
  signal?.throwIfAborted();
  return section;
}

async function main(input, output, expected, signal, evidenceOnly) {
  input = await fs.realpath(input);
  await assertOutsideCheckout(path.dirname(input));
  const data = await loadBusiness(input);
  const plan = {
    status: 'plan',
    sampleType: data.sampleType,
    manifestSha256: data.manifestSha256,
    documents: Object.keys(data.clean).length,
    workflows: data.flows.length,
    snapshots: 2,
    paidCalls: 0,
    endpointTextPolicy,
  };
  if (!output) return plan;
  assert.match(
    expected ?? '',
    /^[a-f0-9]{64}$/u,
    'Expected the reviewed manifest SHA-256',
  );
  assert.ok(
    expected === plan.manifestSha256,
    'Manifest changed since planning',
  );
  const destination = path.resolve(output);
  const parent = await fs.realpath(path.dirname(destination));
  await assertOutsideCheckout(parent);
  const root = path.join(parent, path.basename(destination));
  signal?.throwIfAborted();
  const composeEnvironment = await localComposeEnvironment();
  await preflight();
  const compiled = await fingerprint(path.resolve(__dirname, '../../dist/src'));
  signal?.throwIfAborted();
  await fs.mkdir(root, { mode: 0o700 });
  const report = {
    ...plan,
    status: 'running',
    profile: evidenceOnly ? 'evidence-only' : 'full',
    build: compiled.sha256,
    releaseEligible: false,
    limits,
  };
  const save = async () => {
    const target = path.join(root, 'business.private.json');
    await fs.writeFile(
      `${target}.tmp`,
      JSON.stringify(report, null, 2) + '\n',
      { mode: 0o600 },
    );
    await fs.rename(`${target}.tmp`, target);
  };
  const checkpoint = (snapshot) => async (stage) => {
    report[snapshot] = stage;
    await save();
  };
  try {
    const original = await runSnapshot(
      root,
      data,
      composeEnvironment,
      checkpoint('original'),
      'original',
      signal,
    );
    const candidate = await runSnapshot(
      root,
      data,
      composeEnvironment,
      checkpoint('candidate'),
      'candidate',
      signal,
      evidenceOnly,
    );
    report.gates = compareSnapshots(
      data.flows,
      original.passes,
      candidate.passes,
      candidate.load ?? {
        sequential: latency([]),
        concurrent: latency([]),
        failures: 0,
      },
    );
    signal?.throwIfAborted();
    report.status = 'complete';
    await save();
    signal?.throwIfAborted();
    return {
      status: report.status,
      sampleType: report.sampleType,
      profile: report.profile,
      evidence: report.gates.passesEvidenceGate,
      performance: report.gates.performance,
      stableGains: report.gates.stableGains.length,
      discoveryFailures: report.gates.discoveryFailures.length,
      releaseEligible: false,
    };
  } catch (error) {
    report.status = signal?.aborted ? 'interrupted' : 'failed';
    if (signal?.aborted) report.interruption = signal.reason;
    delete report.gates;
    await save();
    throw error;
  }
}

async function withInterruption(run, events = process) {
  const controller = new AbortController();
  const handlers = ['SIGINT', 'SIGTERM'].map((signalName) => {
    const handle = () => controller.abort(signalName);
    events.on(signalName, handle);
    return [signalName, handle];
  });
  try {
    return await run(controller.signal);
  } finally {
    for (const [signalName, handle] of handlers) events.off(signalName, handle);
  }
}

module.exports = { withInterruption };

if (require.main === module) {
  process.umask(0o077);
  const [input, mode, output, expected, extra] = process.argv.slice(2);
  if (
    !input ||
    extra ||
    (mode !== undefined &&
      (!['--execute', '--screen'].includes(mode) || !output || !expected))
  ) {
    console.error(
      'Usage: <private-manifest.json> [--execute|--screen <new-private-output> <manifest-sha256>]',
    );
    process.exitCode = 1;
  } else {
    const execute = async (signal) => {
      try {
        console.log(
          JSON.stringify(
            await main(input, output, expected, signal, mode === '--screen'),
          ),
        );
      } catch {
        console.error(
          signal?.aborted
            ? 'Private evaluation interrupted. Check the private report for cleanup status; no production change was made.'
            : 'Private evaluation stopped. Check the approved manifest, local runtime or private logs; no production change was made.',
        );
        process.exitCode =
          signal?.reason === 'SIGINT'
            ? 130
            : signal?.reason === 'SIGTERM'
              ? 143
              : 1;
      }
    };
    if (output) void withInterruption(execute);
    else void execute();
  }
}
