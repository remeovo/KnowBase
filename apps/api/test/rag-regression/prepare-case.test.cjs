const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtemp, readFile, writeFile, rm, stat } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { digest } = require('../ingestion/protocol/validate.cjs');
const { validateCases, compareBaseline, runCases } = require('./score.cjs');
const {
  RegressionCaseExportService,
} = require('../../dist/src/modules/answer-feedback/regression-case-export.service.js');
const fixtures = require('../../../../benchmarks/knowbase-rag-regression-v1/cases.json');

const example = {
  revision: 3,
  slug: 'shipping-limit',
  question: '试验仓库的单件承重上限是多少？',
  previousExcerpt: '旧版单件承重上限为 12 公斤。',
  currentExcerpt: '现行单件承重上限为 18 公斤。',
  quote: '现行单件承重上限为 18 公斤。',
  expectedAnswer: '单件承重上限为 18 公斤。',
  visibility: 'TEAM',
};
const createFixture = (input = example) =>
  new RegressionCaseExportService({
    find: async () => ({
      regressionAddedAt: new Date(),
      verifiedAt: new Date(),
      revision: 3,
      question: 'internal question',
      topK: 1,
    }),
  }).exportCase('internal-feedback-id', { id: 'fixture-admin' }, input);

function run(...args) {
  return spawnSync(
    process.execPath,
    [path.join(__dirname, 'prepare-case.cjs'), ...args],
    { encoding: 'utf8' },
  );
}

test('stages an exported case and a matching baseline without writing tracked fixtures', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'knowbase-prepare-case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'candidate.json');
  const output = path.join(root, 'proposal');
  const candidate = await createFixture();
  await writeFile(input, JSON.stringify(candidate));
  const prepared = run('--case', input, '--output', output);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.match(prepared.stdout, new RegExp(`${fixtures.cases.length + 1}/`));
  const bytes = await readFile(path.join(output, 'cases.json'));
  const cases = validateCases(JSON.parse(bytes));
  const baseline = JSON.parse(
    await readFile(path.join(output, 'baseline.json'), 'utf8'),
  );
  assert.deepEqual(cases.slice(0, -1), fixtures.cases);
  assert.deepEqual(cases.at(-1), candidate);
  assert.equal(
    compareBaseline(await runCases(cases), baseline, digest(bytes)).passed,
    true,
  );
  assert.equal(run('--case', input, '--output', output).status, 2);
  assert.deepEqual(await readFile(path.join(output, 'cases.json')), bytes);
});

test('rejects stale index evidence and leaves no proposed baseline after failure', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'knowbase-prepare-case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'candidate.json');
  const output = path.join(root, 'proposal');
  const candidate = await createFixture();
  // A stale record mislabeled with the current version is no longer filtered.
  candidate.chunks[0].version = 2;
  await writeFile(input, JSON.stringify(candidate));
  const result = run('--case', input, '--output', output);
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stderr,
    /access\/ineligible-evidence-returned\/stale-clause/,
  );
  await assert.rejects(stat(output), { code: 'ENOENT' });
  await writeFile(
    input,
    JSON.stringify({ ...candidate, id: `feedback-${'a'.repeat(61)}` }),
  );
  assert.equal(run('--case', input, '--output', output).status, 2);
  await assert.rejects(stat(output), { code: 'ENOENT' });
});

test('stages the three permission comparisons together and rejects a public document', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'knowbase-permission-case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'candidate.json');
  const output = path.join(root, 'proposal');
  const service = new RegressionCaseExportService({
    find: async () => ({
      regressionAddedAt: new Date(),
      verifiedAt: new Date(),
      revision: 3,
      topK: 1,
    }),
  });
  const bundle = await service.exportPermissionCases(
    'fixture-id',
    { id: 'fixture-admin' },
    {
      ...example,
      slug: 'team-limit',
    },
  );
  await writeFile(input, JSON.stringify(bundle));
  const prepared = run('--case', input, '--output', output);
  assert.equal(prepared.status, 0, prepared.stderr);
  const report = JSON.parse(
    await readFile(path.join(output, 'report.json'), 'utf8'),
  );
  assert.deepEqual(
    report.candidates.map(({ result }) => result),
    ['answered', 'insufficient', 'blocked'],
  );
  assert.deepEqual(report.candidates[0].selected, ['team-clause']);
  assert.deepEqual(report.candidates[1].recalled, []);
  assert.deepEqual(report.candidates[2].cited, []);
  assert.deepEqual(report.candidates[2].selected, ['team-clause']);

  const rejected = path.join(root, 'rejected');
  await writeFile(
    input,
    JSON.stringify({ ...bundle, cases: bundle.cases.slice(0, 2) }),
  );
  assert.equal(run('--case', input, '--output', rejected).status, 2);
  await assert.rejects(stat(rejected), { code: 'ENOENT' });

  const withoutRevocation = structuredClone(bundle.cases[2]);
  delete withoutRevocation.beforePublish;
  const [publication] = await runCases([withoutRevocation]);
  assert.equal(publication.passed, false);
  assert.equal(publication.result, 'answered');

  const tampered = JSON.parse(JSON.stringify(bundle));
  for (const scenario of tampered.cases)
    scenario.documents[0].visibility = 'PUBLIC';
  await writeFile(input, JSON.stringify(tampered));
  const failure = run('--case', input, '--output', rejected);
  assert.equal(failure.status, 1, failure.stderr);
  assert.match(
    failure.stderr,
    /feedback-team-limit-denied: access\/ineligible-evidence-returned\/team-clause/,
  );
  await assert.rejects(stat(rejected), { code: 'ENOENT' });
});
