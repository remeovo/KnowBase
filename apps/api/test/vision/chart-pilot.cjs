const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const {
  upload,
  waitForState,
  workerEnvironment,
} = require('./chart-worker.cjs');

const fixtures = [
  [
    'fred-unrate',
    'originals/fred-unrate.png',
    '65e08f9bf9874ec35c3e7b9235dd996749926b71eb2c1e3e649a184560a2504d',
    '2020-04',
    14.8,
  ],
  [
    'fred-psavert',
    'chart-axis-auto/fred-psavert.png',
    '9007cafbfcadd91382024214d98a32593e2d86d742475d64b56e1ead2df777a5',
    '2020-04',
    31.7,
  ],
  [
    'ons-cpi-2022',
    'chart-real-independent/ons-cpi-2022.png',
    '751f370ddc0409df30324795fe48471e33d3cbd56ba40f199b683df4837a2ea4',
    '2022-10',
    11.1,
  ],
  [
    'ons-cpi-2023',
    'chart-real-independent/ons-cpi-2023.png',
    '910e59e1c876b877025fe7cf1dbba6f93ea4f513c9f7ca2ce5b1b4c0f9424ba5',
    '2023-02',
    10.4,
  ],
  [
    'alphabet-table',
    'originals/alphabet-table.png',
    '957ffc843bfefba70fa31b44e88484ab6cb927f7552c4ba5c6bbb549d64df235',
  ],
  [
    'owid-two-lines',
    'chart-cross-renderer/owid-annual-co2.png',
    '572a84521ea376d7439bbc243adc461f59200568c28c3543cbdbf6d66804c3bc',
  ],
];

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function observation(env, owner, sample, phase) {
  const started = performance.now();
  const { id } = await upload(owner, sample.bytes, `${sample.name}-${phase}`);
  const task = await waitForState(env, id);
  const wallMs = performance.now() - started;
  assert.ok(['completed', 'needs_review'].includes(task.state));
  const route = `/documents/${id}`;
  const draft = task.state === 'needs_review';
  const body = draft
    ? await owner('GET', `${route}/parse-drafts/${task.id}`)
    : (await env.ready(owner, id)).content;
  const { items } = await owner(
    'GET',
    `${route}/evidence?limit=100${draft ? `&draftTaskId=${task.id}` : ''}`,
  );
  const original = items.find(({ id }) => id === 'original-image');
  const candidate = items.find(({ kind }) => kind === 'chart_calibration');
  assert.ok(original && body.markdown.length);
  if (candidate) {
    assert.equal(candidate.data.inputSha256, sample.sha256);
    assert.equal(candidate.data.inputEvidenceId, original.id);
    assert.equal(draft, true);
    assert.equal(body.markdown.includes(candidate.text), false);
  }
  return {
    name: sample.name,
    id,
    wallMs,
    phase,
    state: task.state,
    markdownSha256: digest(
      body.markdown.replace(/\]\([^\n)]+\)/gu, '](<asset>)'),
    ),
    issues: body.quality?.issues.map(({ code }) => code) ?? [],
    ...(candidate && {
      peak: {
        month: candidate.data.peak.month.month,
        value: candidate.data.peak.ordinate.value,
      },
    }),
  };
}

async function attachEvents(output, rows) {
  const events = (await readFile(join(output, 'api.log'), 'utf8'))
    .split('\n')
    .flatMap((line) => {
      const index = line.indexOf('{"event":"ingestion.chart.review"');
      return index < 0 ? [] : [JSON.parse(line.slice(index))];
    });
  for (const row of rows) {
    const matches = events.filter(({ documentId }) => documentId === row.id);
    assert.equal(matches.length, row.phase === 'off' ? 0 : 1, row.name);
    if (matches[0])
      row.chart = {
        outcome: matches[0].outcome,
        durationMs: matches[0].durationMs,
      };
  }
}

async function run(input, output) {
  assert.ok(input && output);
  output = resolve(output);
  const samples = await Promise.all(
    fixtures.map(async ([name, file, sha256, month, value]) => {
      const bytes = await readFile(join(input, file));
      assert.equal(digest(bytes), sha256, name);
      return { name, bytes, sha256, month, value };
    }),
  );
  await mkdir(output, { mode: 0o700 });
  const env = await workerEnvironment({
    CHART_CALIBRATION_ENABLED: 'false',
    INGESTION_PARSE_CONCURRENCY: '2',
    RABBITMQ_PREFETCH: '2',
  });
  const report = { status: 'running', rows: [] };
  try {
    await env.start(output);
    const owner = await env.login('owner');
    for (const sample of samples)
      report.rows.push(await observation(env, owner, sample, 'off'));
    await env.stopApplication();
    env.applicationOptions.env.CHART_CALIBRATION_ENABLED = 'true';
    await env.launchApplication();
    for (const sample of samples)
      report.rows.push(await observation(env, owner, sample, 'on'));
    report.rows.push(
      ...(await Promise.all([
        observation(env, owner, samples[2], 'burst'),
        observation(env, owner, samples[3], 'burst'),
      ])),
    );
    await attachEvents(output, report.rows);
    for (const sample of samples) {
      const [off, on] = report.rows.filter(
        (row) => row.name === sample.name && row.phase !== 'burst',
      );
      assert.ok(!off.peak);
      assert.deepEqual(on.markdownSha256, off.markdownSha256);
      if (sample.month) {
        assert.equal(on.chart.outcome, 'candidate');
        assert.equal(on.peak.month, sample.month);
        assert.ok(Math.abs(on.peak.value - sample.value) <= 0.25);
      } else {
        assert.equal(on.chart.outcome, 'unresolved');
        assert.equal(on.peak, undefined);
        assert.deepEqual(on.issues, off.issues);
      }
    }
    const burst = report.rows.filter((row) => row.phase === 'burst');
    assert.deepEqual(burst.map((row) => row.chart.outcome).sort(), [
      'busy',
      'candidate',
    ]);
    assert.ok(
      burst.every(
        (row) => Boolean(row.peak) === (row.chart.outcome === 'candidate'),
      ),
    );
    report.status = 'passed';
  } finally {
    try {
      await env.close();
    } finally {
      await writeFile(
        join(output, 'report.json'),
        JSON.stringify(report, null, 2) + '\n',
        { mode: 0o600 },
      );
    }
  }
}

run(...process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
