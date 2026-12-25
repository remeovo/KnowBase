const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const prettier = require('prettier');
const { digest } = require('../ingestion/protocol/validate.cjs');
const { newArchive } = require('../ingestion/assessment/archive.cjs');
const { validateCases, runCases, compareBaseline } = require('./score.cjs');

const root = path.resolve(__dirname, '../../../..');
const suite = path.join(root, 'benchmarks/knowbase-rag-regression-v1');

async function prepareCase(input, output) {
  const caseFile = await readFile(path.join(suite, 'cases.json'));
  const dataset = JSON.parse(caseFile);
  const baseline = JSON.parse(
    await readFile(path.join(suite, 'baseline.json'), 'utf8'),
  );
  const candidate = JSON.parse(await readFile(input, 'utf8'));
  assert.equal(
    candidate?.derivedFrom,
    'verified-feedback-template',
    'Expected an exported feedback regression case',
  );
  assert.match(candidate.id, /^feedback-[a-z][a-z0-9-]{2,59}$/);
  const cases = validateCases({
    ...dataset,
    cases: [...dataset.cases, candidate],
  });
  const results = await runCases(cases);
  const candidateResult = results.at(-1);
  const comparison = compareBaseline(
    results.slice(0, -1),
    baseline,
    digest(caseFile),
  );
  const regressions = [...comparison.regressions];
  if (!candidateResult.passed) regressions.push(candidateResult);
  for (const { id, failures } of regressions) {
    const reasons = failures.map(({ stage, code, chunk }) =>
      [stage, code, chunk].filter(Boolean).join('/'),
    );
    console.error(`${id}: ${reasons.join(', ')}`);
  }
  if (regressions.length) return false;

  const text = await prettier.format(
    JSON.stringify({ ...dataset, cases }),
    { parser: 'json' },
  );
  const updated = {
    ...baseline,
    caseDigest: digest(text),
    commit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    results: results.map(({ id, passed }) => ({ id, passed })),
  };
  const save = await newArchive(output);
  try {
    await save('baseline.json', updated);
    await save('report.json', {
      caseDigest: updated.caseDigest,
      baselineCases: comparison.total,
      candidate: candidateResult,
    });
    // The digest covers the actual, formatted bytes that will be reviewed in the PR.
    await writeFile(path.join(output, 'cases.json'), text, { flag: 'wx' });
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
  console.log(
    `${cases.length}/${cases.length} cases passed. Review the proposed cases.json and baseline.json in ${output}`,
  );
  return true;
}

async function main(args) {
  const { values } = parseArgs({
    args,
    options: { case: { type: 'string' }, output: { type: 'string' } },
  });
  assert.ok(
    values.case?.trim() && values.output?.trim(),
    'Provide --case and --output',
  );
  return prepareCase(
    path.resolve(values.case),
    path.resolve(values.output),
  );
}

if (require.main === module)
  main(process.argv.slice(2))
    .then((passed) => {
      if (!passed) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 2;
    });
