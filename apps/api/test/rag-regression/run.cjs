const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { digest } = require('../ingestion/protocol/validate.cjs');
const { newArchive } = require('../ingestion/assessment/archive.cjs');
const {
  validateCases,
  runCases,
  compareBaseline,
  simulateRankingRegression,
} = require('./score.cjs');

const root = path.resolve(__dirname, '../../../..');
const suite = path.join(root, 'benchmarks/knowbase-rag-regression-v1');

async function main(args) {
  const { values } = parseArgs({
    args,
    options: {
      output: { type: 'string' },
      'simulate-ranking-regression': { type: 'boolean' },
    },
  });
  const source = await readFile(path.join(suite, 'cases.json'));
  const caseDigest = digest(source);
  const cases = validateCases(JSON.parse(source));
  const baseline = JSON.parse(
    await readFile(path.join(suite, 'baseline.json'), 'utf8'),
  );
  const simulation = values['simulate-ranking-regression'] ?? false;
  const results = await runCases(
    simulation ? simulateRankingRegression(cases) : cases,
  );
  const comparison = compareBaseline(results, baseline, caseDigest);
  const git = (...parameters) =>
    execFileSync('git', parameters, { cwd: root, encoding: 'utf8' }).trim();
  const report = {
    schema: 'knowbase-rag-regression-report-v1',
    caseDigest,
    mode: simulation
      ? 'simulated-ranking-regression'
      : 'offline-rule-replay',
    baselineCommit: baseline.commit,
    candidate: {
      commit: git('rev-parse', 'HEAD'),
      dirty: Boolean(git('status', '--porcelain')),
    },
    ...comparison,
    results,
  };
  if (values.output) {
    assert.ok(values.output.trim(), 'Expected a new output directory');
    const save = await newArchive(path.resolve(values.output));
    await save('report.json', report);
  }
  console.log(
    `${comparison.total - comparison.regressions.length}/${comparison.total} cases passed (${report.mode})`,
  );
  for (const { id, failures } of comparison.regressions) {
    const reasons = failures.map(
      ({ stage, code, chunk }) =>
        `${stage}/${code}${chunk ? `/${chunk}` : ''}`,
    );
    console.error(`${id}: ${reasons.join(', ')}`);
  }
  return comparison.passed;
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
