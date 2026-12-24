const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { loadBusiness } = require('./declared-route-business-fixture.cjs');
const { compareSnapshots } = require('./declared-route-business-gate.cjs');
const { endpointTextPolicy } = require('./declared-route-endpoint-text.cjs');
const {
  PrivateGraphEnvironment,
} = require('./declared-route-business-environment.cjs');
const { latency, limits } = require('./declared-route-pilot.cjs');

const hash = (content) => createHash('sha256').update(content).digest('hex');
const flows = ['dispatch', 'archive'].map((id) => ({
  id,
  question: `How does the synthetic ${id} process work?`,
  textQualifier: `${id} Inbox Relay Vault`,
  request: { fromId: `${id}.inbox`, toId: `${id}.vault`, kind: 'forwards-to' },
  documents: [`${id}-inbox`, `${id}-relay`],
}));

test('both snapshots retain the legacy graph configuration and only the candidate enables route lookup', () => {
  const original = new PrivateGraphEnvironment('/original', false, {});
  const candidate = new PrivateGraphEnvironment('/candidate', true, {});
  const { GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED: cleanLookup, ...cleanSettings } =
    original.applicationEnvironment;
  const {
    GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED: markedLookup,
    ...markedSettings
  } = candidate.applicationEnvironment;
  assert.equal(cleanLookup, 'false');
  assert.equal(markedLookup, 'true');
  assert.deepEqual(cleanSettings, markedSettings);
  assert.equal(cleanSettings.M8_RECALL_ONLY, 'false');
  assert.equal(cleanSettings.RAG_DIRECTED_ROUTE_EVIDENCE, 'false');
  assert.notEqual(original.project, candidate.project);
});

test('cleanup verification checks stopped containers as well as project volumes and networks', async (context) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'm8-docker-cleanup-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const env = new PrivateGraphEnvironment(directory, true, { PATH: directory });
  const label = `label=com.docker.compose.project=${env.project}`;
  await fs.writeFile(
    path.join(directory, 'docker'),
    `#!/bin/sh
case "$*" in
  'container ls --all --quiet --filter ${label}'|'volume ls --quiet --filter ${label}'|'network ls --quiet --filter ${label}')
    if [ "$1" = "$LEFTOVER" ]; then printf 'leftover-id\\n'; fi ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  assert.equal(await env.verifyCleaned(), true);
  for (const kind of ['container', 'volume', 'network']) {
    env.composeEnvironment.LEFTOVER = kind;
    assert.equal(await env.verifyCleaned(), false);
  }
});

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'm8-business-test-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'sources');
  await fs.mkdir(directory);
  const manifest = {
    schema: 'graph-declared-route-business-v1',
    sampleType: 'synthetic',
    approvedForLocalEvaluation: true,
    topK: 3,
    flows: structuredClone(flows),
    documents: {},
  };
  const write = async (
    id,
    excerpt,
    declaration,
    body = `# Synthetic ${id}\n\n${excerpt ?? 'Fabricated background notes.'}\n`,
  ) => {
    const file = `${id}.md`;
    await fs.writeFile(path.join(directory, file), body);
    manifest.documents[id] = { file, sha256: hash(body), excerpt, declaration };
    return body;
  };
  for (const { id, documents } of flows) {
    await write(
      documents[0],
      `Inbox forwards synthetic ${id} records to Relay.`,
      `Route: [${id}.inbox|Inbox] -forwards-to-> [${id}.relay|Relay]`,
    );
    await write(
      documents[1],
      `Relay forwards synthetic ${id} records to Vault.`,
      `Route: [${id}.relay|Relay] -forwards-to-> [${id}.vault|Vault]`,
    );
  }
  await write('background');
  const input = path.join(directory, 'manifest.json');
  const save = () => fs.writeFile(input, JSON.stringify(manifest));
  await save();
  return { root, directory, manifest, input, write, save };
}

test('keeps the original source unchanged and annotates only reviewed documents', async (context) => {
  const { directory, input, manifest } = await fixture(context);
  const loaded = await loadBusiness(input);
  assert.equal(loaded.sampleType, 'synthetic');
  assert.equal(loaded.manifestSha256, hash(await fs.readFile(input)));
  for (const [id, item] of Object.entries(manifest.documents)) {
    assert.equal(
      loaded.clean[id],
      await fs.readFile(path.join(directory, item.file), 'utf8'),
    );
    if (!item.excerpt) assert.equal(loaded.marked[id], loaded.clean[id]);
    else
      assert.ok(
        loaded.marked[id].includes(
          `${item.declaration}\nRoute-Support: ${item.excerpt}`,
        ),
      );
  }
  assert.deepEqual(
    Object.keys(loaded.markup),
    flows.flatMap(({ documents }) => documents),
  );
});

test('fails closed on missing approval, invalid provenance and changed source bytes', async (context) => {
  const { directory, input, manifest, save } = await fixture(context);
  manifest.approvedForLocalEvaluation = false;
  await save();
  await assert.rejects(loadBusiness(input), /approval is required/u);
  manifest.approvedForLocalEvaluation = true;
  manifest.sampleType = '';
  await save();
  await assert.rejects(loadBusiness(input), /declared sample type/u);
  manifest.sampleType = 'synthetic';
  await save();
  await fs.appendFile(
    path.join(directory, 'background.md'),
    'Unreviewed edit\n',
  );
  await assert.rejects(loadBusiness(input), /digest changed/u);
});

test('requires a frozen graph search term for each approved business flow', async (context) => {
  const { input, manifest, save } = await fixture(context);
  manifest.sampleType = 'approved-business';
  await save();
  await assert.rejects(loadBusiness(input), /frozen graph search term/u);
  for (const flow of manifest.flows) flow.graphQuery = ' Inbox ';
  await save();
  const loaded = await loadBusiness(input);
  assert.deepEqual(
    loaded.flows.map(({ graphQuery }) => graphQuery),
    ['Inbox', 'Inbox'],
  );
});

test('rejects path traversal, symlinks escaping the private directory and duplicate content', async (context) => {
  const { root, directory, input, manifest, save } = await fixture(context);
  const outside = path.join(root, 'outside.md');
  await fs.writeFile(outside, 'Outside fixture\n');
  manifest.documents.background.file = '../outside.md';
  await save();
  await assert.rejects(loadBusiness(input), /local relative file/u);
  await fs.symlink(outside, path.join(directory, 'symlink.md'));
  manifest.documents.background.file = 'symlink.md';
  await save();
  await assert.rejects(loadBusiness(input), /outside the private directory/u);
  manifest.documents.background = { ...manifest.documents['dispatch-inbox'] };
  await save();
  await assert.rejects(loadBusiness(input), /Duplicate document content/u);
});

test('rejects preannotated sources, unsupported excerpts and non-independent workflows', async (context) => {
  const { input, manifest, save, write } = await fixture(context);
  await write(
    'background',
    undefined,
    undefined,
    '# Synthetic\n\n> Route: Already marked\n',
  );
  await save();
  await assert.rejects(
    loadBusiness(input),
    /must not contain path annotations/u,
  );
  await write('background');
  const original = { ...manifest.documents['dispatch-inbox'] };
  manifest.documents['dispatch-inbox'].excerpt =
    'Fabricated evidence absent from the source.';
  await save();
  await assert.rejects(loadBusiness(input), /one original paragraph/u);
  manifest.documents['dispatch-inbox'] = original;
  manifest.flows[1].request = { ...manifest.flows[0].request };
  await save();
  await assert.rejects(loadBusiness(input), /distinct namespaces/u);
});

test('preview prints only aggregates and a changed manifest fails before starting a stack', async (context) => {
  const { root, input, save, manifest } = await fixture(context);
  const runner = path.join(__dirname, 'declared-route-business-run.cjs');
  const env = { ...process.env, PATH: '' };
  const preview = spawnSync(process.execPath, [runner, input], {
    env,
    encoding: 'utf8',
  });
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(!preview.stdout.includes(flows[0].question));
  const reviewed = JSON.parse(preview.stdout);
  assert.deepEqual(reviewed, {
    status: 'plan',
    sampleType: 'synthetic',
    manifestSha256: hash(await fs.readFile(input)),
    documents: 5,
    workflows: 2,
    snapshots: 2,
    paidCalls: 0,
    endpointTextPolicy,
  });
  const checkout = path.join(root, 'checkout');
  await fs.mkdir(checkout);
  await fs.writeFile(path.join(checkout, '.git'), 'gitdir: unused\n');
  const checkedInOutput = path.join(checkout, 'run');
  const unsafe = spawnSync(
    process.execPath,
    [runner, input, '--execute', checkedInOutput, reviewed.manifestSha256],
    { env, encoding: 'utf8' },
  );
  assert.equal(unsafe.status, 1);
  await assert.rejects(fs.stat(checkedInOutput), { code: 'ENOENT' });
  manifest.flows[0].question += ' Updated.';
  await save();
  const output = path.join(root, 'run');
  const invalid = spawnSync(
    process.execPath,
    [runner, input, '--execute', output, reviewed.manifestSha256],
    { env, encoding: 'utf8' },
  );
  assert.equal(invalid.status, 1);
  assert.ok(!invalid.stderr.includes(manifest.flows[0].question));
  await assert.rejects(fs.stat(output), { code: 'ENOENT' });
});

const timing = {
  sequential: latency(Array(limits.sequentialRequests).fill(40)),
  concurrent: latency(Array(limits.concurrentRequests).fill(100)),
  failures: 0,
};

function passes(withGraph) {
  return [flows, [...flows].reverse()].map((round) =>
    round.map(({ id }) => ({
      id,
      baseline: [true, false],
      text: [false, true],
      endpointText: [false, true],
      answerBaseline: [false, true],
      ...(withGraph && {
        graph: [true, true],
        exact: true,
        readback: true,
        discovery: { complete: true, hiddenPaths: 0, ms: 20 },
        falsePaths: 0,
        negative: ['reversed', 'wrong-kind', 'no-path', 'other-team'].map(
          (name) => ({ name, hops: 0 }),
        ),
      }),
    })),
  );
}

test('counts stable gains only when neither snapshot has a complete text control', () => {
  const original = passes(false);
  const candidate = passes(true);
  const result = compareSnapshots(flows, original, candidate, timing);
  assert.deepEqual(
    result.stableGains,
    flows.map(({ id }) => id),
  );
  assert.equal(result.passesEvidenceGate, true);
  assert.equal(result.performance, true);
  assert.equal(result.releaseEligible, false);
  original[1][0].text = [true, true];
  const tie = compareSnapshots(flows, original, candidate, timing);
  assert.equal(tie.gains.length, 2);
  assert.deepEqual(tie.stableGains, [flows[0].id]);
  assert.equal(tie.passesEvidenceGate, false);
});

test('endpoint fusion reaching full coverage in either snapshot disqualifies the gain', () => {
  for (const marked of [false, true]) {
    const original = passes(false);
    const candidate = passes(true);
    (marked ? candidate : original)[1][0].endpointText = [true, true];
    const outcome = compareSnapshots(flows, original, candidate, timing);
    assert.deepEqual(outcome.stableGains, [flows[0].id]);
    assert.equal(outcome.passesEvidenceGate, false);
  }
});

test('an evidence-only screen does not pass the performance or release gates', () => {
  const result = compareSnapshots(flows, passes(false), passes(true), {
    sequential: latency([]),
    concurrent: latency([]),
    failures: 0,
  });
  assert.equal(result.passesEvidenceGate, true);
  assert.equal(result.performance, false);
  assert.equal(result.releaseEligible, false);
});

test('direct route success is not sufficient if the graph page misses it or leaks a path', () => {
  const candidate = passes(true);
  candidate[0][0].discovery.complete = false;
  candidate[1][0].discovery.hiddenPaths = 1;
  const result = compareSnapshots(flows, passes(false), candidate, timing);
  assert.equal(result.gains.length, 2);
  assert.deepEqual(
    result.discoveryFailures,
    flows.map(({ id }) => id),
  );
  assert.deepEqual(result.stableGains, []);
  assert.equal(result.passesEvidenceGate, false);
  delete candidate[0][0].discovery;
  assert.throws(
    () => compareSnapshots(flows, passes(false), candidate, timing),
    /Invalid graph search verification/i,
  );
});

test('detects lost clean baseline evidence and any negative control that returns a path', () => {
  const original = passes(false);
  const candidate = passes(true);
  candidate[0][0].graph = [false, true];
  candidate[0][0].baseline = [false, false];
  candidate[0][1].negative[0].hops = 1;
  candidate[0][1].falsePaths = 1;
  const result = compareSnapshots(flows, original, candidate, timing);
  assert.deepEqual(result.regressions, []);
  assert.deepEqual(result.cleanRegressions, [flows[0].id]);
  assert.deepEqual(
    result.failures,
    flows.map(({ id }) => id),
  );
  assert.equal(result.passesEvidenceGate, false);
});

test('rejects malformed or incomplete measurements rather than treating them as text misses', () => {
  const original = passes(false);
  const candidate = passes(true);
  assert.throws(
    () => compareSnapshots(flows, original.slice(0, 1), candidate, timing),
    /two snapshot passes/u,
  );
  assert.throws(
    () =>
      compareSnapshots(flows, original, candidate, {
        ...timing,
        concurrent: { count: 80, p95: null },
      }),
    /Invalid latency sample/u,
  );
  candidate[0][0].negative.pop();
  assert.throws(
    () => compareSnapshots(flows, original, candidate, timing),
    /Missing negative controls/u,
  );
  original[0][0].text = Array(2);
  assert.throws(
    () => compareSnapshots(flows, original, passes(true), timing),
    /Invalid text coverage row/u,
  );
  delete candidate[0][0].endpointText;
  assert.throws(
    () => compareSnapshots(flows, passes(false), candidate, timing),
    /Invalid text coverage row/u,
  );
});
