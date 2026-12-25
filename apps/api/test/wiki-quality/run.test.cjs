const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runWikiQuality } = require('./run.cjs');

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'wiki-quality-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configFile = path.join(root, 'mock.env');
  await writeFile(
    configFile,
    'DEEPSEEK_API_KEY=fixture-only\nDEEPSEEK_BASE_URL=http://127.0.0.1:1/v1\nDEEPSEEK_MODEL=ignored\n',
  );
  return { root, configFile };
}

function modelResponse(usage) {
  return Response.json({
    id: 'chatcmpl-mock',
    model: 'deepseek-flash',
    created: 0,
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: '[{"heading":"测试","text":"模拟草稿。","citations":[1]}]',
        },
      },
    ],
    ...(usage
      ? {
          usage: {
            prompt_tokens: 100,
            completion_tokens: 10,
            total_tokens: 110,
          },
        }
      : {}),
  });
}

test('preview uses the production composer without reading config or issuing requests', async (t) => {
  const { root } = await fixture(t);
  const previewDir = path.join(root, 'preview');
  const result = await runWikiQuality(previewDir, {
    configFile: path.join(root, 'missing.env'),
    fetcher: () => assert.fail('Preview must not make a call'),
  });
  assert.equal(result.status, 'plan-only-no-model-calls');
  assert.equal(result.budget.calls, 0);
  assert.equal(
    JSON.parse(await readFile(path.join(previewDir, 'plan.json'))).cases.length,
    2,
  );
  await assert.rejects(runWikiQuality(previewDir), { code: 'EEXIST' });
});

test('execution is blocked with no explicit runtime configuration', async (t) => {
  const { root } = await fixture(t);
  const result = await runWikiQuality(path.join(root, 'blocked'), {
    execute: true,
    fetcher: () => assert.fail('Missing config must block sending'),
  });
  assert.equal(result.status, 'blocked-model-configuration');
  assert.equal(result.budget.calls, 0);
});

test('collects only Flash outputs, preserves source numbering and charges measured use', async (t) => {
  const { root, configFile } = await fixture(t);
  const output = path.join(root, 'collected');
  let sent = 0;
  const result = await runWikiQuality(output, {
    execute: true,
    configFile,
    fetcher: async (_url, init) => {
      sent++;
      const input = JSON.parse(init.body);
      assert.equal(input.model, 'deepseek-flash');
      assert.equal(input.thinking.type, 'disabled');
      assert.equal(input.stream, false);
      assert.doesNotMatch(
        JSON.stringify(input.messages),
        /一一绑定|不编造提交天数/,
      );
      return modelResponse(true);
    },
  });
  assert.equal(result.status, 'collected-awaiting-human-review');
  assert.equal(sent, 2);
  assert.equal(result.budget.observedTokens, 220);
  assert.equal(result.records.length, 2);
  const draft = JSON.parse(
    await readFile(path.join(output, result.records[0].file)),
  );
  assert.deepEqual(draft.sections[0].citations, [1]);
});

test('does not send the second request if first-call usage is missing', async (t) => {
  const { root, configFile } = await fixture(t);
  const result = await runWikiQuality(path.join(root, 'unknown'), {
    execute: true,
    configFile,
    fetcher: async () => modelResponse(false),
  });
  assert.equal(result.status, 'stopped-evaluation-budget');
  assert.equal(result.budget.stopReason, 'unmeasured-usage');
  assert.equal(result.budget.calls, 1);
  assert.equal(result.budget.unknownUsageCalls, 1);
});
