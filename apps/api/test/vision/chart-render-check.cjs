const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { calibrateChart } = require('../../scripts/chart/chart-calibration.cjs');

function grade(result, expected) {
  if (!expected) return result.status === 'unresolved' ? 'abstained' : 'wrong';
  const wrongPeak =
    result.peak &&
    (result.peak.month.month !== expected.month ||
      !Number.isFinite(result.peak.ordinate.value) ||
      Math.abs(result.peak.ordinate.value - expected.value) >
        expected.tolerance);
  const wrongTail =
    result.tail &&
    (!expected.tail ||
      result.tail.from.month !== expected.tail[0] ||
      result.tail.endpoint.month !== expected.tail[1] ||
      result.tail.trend !== 'approximately-flat');
  if (wrongPeak || wrongTail) return 'wrong';
  return result.peak && (!expected.tail || result.tail) ? 'match' : 'missed';
}

function run(input, ocrDirectory, split) {
  assert.ok(['development', 'holdout'].includes(split));
  const manifest = JSON.parse(
    readFileSync(join(input, 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.schema, 'month-axis-renderer-fixtures-v1');
  const samples = manifest.samples.filter((sample) => sample.split === split);
  assert.ok(samples.length);
  const rows = samples.map(({ id, engine, imageSha256, expected }) => {
    assert.match(id, /^[a-z0-9-]+$/u);
    const bytes = readFileSync(join(input, `${id}.png`));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), imageSha256);
    const ocr = JSON.parse(
      readFileSync(join(ocrDirectory, `${id}.json`), 'utf8'),
    );
    assert.equal(ocr.imageSha256, imageSha256);
    const result = calibrateChart(bytes, ocr);
    return {
      id,
      engine,
      imageSha256,
      expected,
      result,
      outcome: grade(result, expected),
    };
  });
  const summary = Object.fromEntries(
    ['match', 'missed', 'abstained', 'wrong'].map((outcome) => [
      outcome,
      rows.filter((row) => row.outcome === outcome).length,
    ]),
  );
  return { schema: 'month-axis-renderer-results-v1', split, summary, rows };
}

if (require.main === module) {
  const report = run(...process.argv.slice(2));
  console.log(JSON.stringify(report, null, 2));
  if (report.summary.missed || report.summary.wrong) process.exitCode = 1;
}

module.exports = { grade, run };
