const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const runner = path.join(__dirname, 'compare.cjs');
test('preview requires Flash and explicit budgets without reading credentials or starting model services', async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'knowbase-m6-plan-'),
  );
  try {
    const output = path.join(root, 'preview');
    await exec(process.execPath, [
      runner,
      output,
      '--model',
      'deepseek-flash',
      '--max-calls',
      '32',
      '--max-tokens',
      '120000',
      '--api-config',
      '/does-not-exist',
      '--gateway-config',
      '/does-not-exist',
    ]);
    const plan = JSON.parse(
      await fs.readFile(path.join(output, 'plan.json')),
    );
    assert.equal(plan.rounds, 1);
    assert.equal(plan.caseIds.length, 6);
    assert.equal(plan.model, 'deepseek-flash');
    assert.deepEqual(await fs.readdir(output), ['plan.json']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
for (const options of [
  [
    '--model',
    'deepseek-pro',
    '--max-calls',
    '32',
    '--max-tokens',
    '120000',
  ],
  ['--model', 'deepseek-flash'],
])
  test(
    'invalid model or budget fails before creating output ' +
      options.join(' '),
    async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'knowbase-m6-plan-'),
      );
      const output = path.join(root, 'absent');
      try {
        await assert.rejects(
          exec(process.execPath, [runner, output, ...options]),
        );
        await assert.rejects(fs.stat(output), { code: 'ENOENT' });
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );

test('acceptance cannot select an easier question subset', async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'knowbase-decision-plan-'),
  );
  const output = path.join(root, 'absent');
  try {
    await assert.rejects(
      exec(process.execPath, [
        runner,
        output,
        '--model',
        'deepseek-flash',
        '--profile',
        'acceptance',
        '--cases',
        'normal-entry',
        '--max-calls',
        '60',
        '--max-tokens',
        '180000',
      ]),
    );
    await assert.rejects(fs.stat(output), { code: 'ENOENT' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
