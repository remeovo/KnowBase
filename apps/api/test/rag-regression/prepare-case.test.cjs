const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  stat,
} = require('node:fs/promises');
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
  }).exportCase('internal-feedback-id', input);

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
  assert.match(
    prepared.stdout,
    new RegExp(`${fixtures.cases.length + 1}/`),
  );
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
