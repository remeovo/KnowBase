const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const compare = path.join(__dirname, 'compare.cjs');
const cases = ['screenshot-text', 'table-grid'];
const args = [
  '--model',
  'deepseek-flash',
  '--cases',
  cases.join(','),
  '--max-calls',
  '10',
  '--max-tokens',
  '40000',
];

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'knowbase-vision-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'plan');
  return {
    output,
    run: (arguments_) =>
      spawnSync(process.execPath, [compare, output, ...arguments_], {
        encoding: 'utf8',
      }),
  };
}

test('vision preview freezes inputs and does not need provider credentials or create telemetry', (t) => {
  const { run, output } = fixture(t);
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'preview-no-model-calls');
  const plan = JSON.parse(readFileSync(path.join(output, 'plan.json'), 'utf8'));
  assert.deepEqual(plan.caseIds, cases);
  assert.deepEqual(plan.variants, ['ocr', 'auto']);
  assert.ok(plan.images.every((image) => /^[a-f0-9]{64}$/.test(image.sha256)));
  assert.equal(existsSync(path.join(output, 'telemetry.private.jsonl')), false);
});
test('vision-only preview plans no answer generation', (t) => {
  const { run, output } = fixture(t);
  const result = run([...args, '--vision-only']);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(readFileSync(path.join(output, 'plan.json'), 'utf8'));
  assert.deepEqual(plan.caseIds, cases);
  assert.deepEqual(plan.variants, ['vision-only']);
  assert.match(plan.scope, /No answers/);
});
for (const [index, value] of [
  [1, 'deepseek-pro'],
  [3, 'unknown'],
  [5, '0'],
]) {
  test(`vision preview rejects invalid ${args[index - 1]} before creating an output`, (t) => {
    const { run, output } = fixture(t);
    const invalid = [...args];
    invalid[index] = value;
    assert.equal(run(invalid).status, 1);
    assert.equal(existsSync(output), false);
  });
}
