// Free contract test: real pinned LiteLLM, local fake vision upstream only.
// Four PNG payloads exercise routing/serialization, not model image understanding.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { PNG } = require('pngjs');
const {
  load,
  apiRequire,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { startGateway } = require('../model-gateway/environment.cjs');
const { ConfigService } = apiRequire('@nestjs/config');
let upstream,
  gateway,
  seen = [],
  mode = 'ok';
before(
  async () => {
    upstream = createServer(async (req, res) => {
      let raw = '';
      for await (const p of req) raw += p;
      if (!raw || req.aborted) {
        res.end();
        return;
      }
      const body = JSON.parse(raw);
      seen.push(body);
      assert.equal(body.model, 'fixture-vision-v1');
      assert.equal(req.headers.authorization, 'Bearer local-vision-test-key');
      const image = body.messages.find((m) => m.role === 'user').content[0]
        .image_url.url;
      assert.equal(
        PNG.sync.read(Buffer.from(image.split(',')[1], 'base64')).width,
        64,
      );
      if (mode === 'hold') return;
      if (mode === 'failure') {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"local fake failure"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          model: 'fixture-vision-v1',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  description: '本地协议桩输出',
                  facts: [],
                  relations: [],
                  uncertain: ['本测试不评估真实图片理解'],
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 20,
            completion_tokens: 10,
            total_tokens: 30,
          },
        }),
      );
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    gateway = await startGateway({
      upstream: 'http://127.0.0.1:1/v1',
      output: 'reports/modernization-m7/vision-gateway-' + process.pid,
      configFile: 'services/model-gateway/config.vision.json',
      environment: {
        VISION_UPSTREAM_MODEL: 'openai/fixture-vision-v1',
        VISION_UPSTREAM_BASE_URL:
          'http://127.0.0.1:' + upstream.address().port + '/v1',
        VISION_UPSTREAM_API_KEY: 'local-vision-test-key',
      },
    });
  },
  { timeout: 180000 },
);
after(async () => {
  await gateway?.close();
  if (upstream)
    await new Promise((r) => {
      upstream.close(r);
      upstream.closeAllConnections();
    });
});
function adapter() {
  return new (load(
    'documents/parsing/vision/vision-description.adapter.js',
  ).VisionDescriptionAdapter)(
    new ConfigService({
      IMAGE_ANALYSIS_MODE: 'auto',
      LITELLM_BASE_URL: gateway.origin + '/v1',
      LITELLM_API_KEY: gateway.key,
      VISION_MODEL: 'knowledge-vision',
      VISION_MODEL_REVISION: 'fixture-v1',
    }),
  );
}
for (const [index, name] of [
  'screenshot',
  'scanned-table',
  'flowchart',
  'statistical-chart',
].entries())
  test(
    name + ' PNG traverses real LiteLLM and preserves measured usage',
    async () => {
      const png = new PNG({ width: 64, height: 64 });
      for (let i = 0; i < png.data.length; i += 4) {
        png.data[i] = 30 + index * 40;
        png.data[i + 1] = 120;
        png.data[i + 2] = 200;
        png.data[i + 3] = 255;
      }
      const r = await adapter().describe(PNG.sync.write(png), 'image/png');
      assert.equal(r.description, '本地协议桩输出');
      assert.deepEqual(r.usage, {
        inputTokens: 20,
        outputTokens: 10,
        totalTokens: 30,
      });
      assert.deepEqual(r.model, {
        requested: 'knowledge-vision',
        returned: 'knowledge-vision',
      });
    },
  );
test('provider failure is surfaced without a transport retry or silent OCR success', async () => {
  mode = 'failure';
  const before = seen.length;
  const png = PNG.sync.write(new PNG({ width: 64, height: 64 }));
  await assert.rejects(
    adapter().describe(png, 'image/png'),
    /provider unavailable/,
  );
  assert.equal(seen.length, before + 1);
  mode = 'ok';
});
test(
  'caller cancellation aborts the in-flight vision request',
  async () => {
    mode = 'hold';
    const before = seen.length;
    const controller = new AbortController();
    const pending = assert.rejects(
      adapter().describe(
        PNG.sync.write(new PNG({ width: 64, height: 64 })),
        'image/png',
        controller.signal,
      ),
    );
    while (seen.length === before) await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await pending;
    mode = 'ok';
  },
  { timeout: 10000 },
);
