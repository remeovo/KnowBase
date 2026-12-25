const assert = require('node:assert/strict');
const { test } = require('node:test');
const { boundedGraph } = require('./holdout-graph.cjs');

test('limits only the local graph model and preserves cancellation and other options', () => {
  const guard = boundedGraph(50, 1000);
  const controller = new AbortController();
  const request = guard.request({
    body: JSON.stringify({
      model: 'qwen2.5:0.5b',
      stream: true,
      options: { temperature: 0, num_predict: -1 },
    }),
    signal: controller.signal,
  });
  assert.deepEqual(JSON.parse(request.body), {
    model: 'qwen2.5:0.5b',
    stream: true,
    options: { temperature: 0, num_predict: 50 },
  });
  assert.equal(request.signal.aborted, false);
  controller.abort();
  assert.equal(request.signal.aborted, true);
  assert.throws(() =>
    guard.request({ body: JSON.stringify({ model: 'other' }) }),
  );
});

test('records omissions without fabricating edges and propagates unrelated extraction failures', async () => {
  class LimitError extends Error {}
  const guard = boundedGraph();
  const complete = { entities: [{ name: 'Milvus' }], relations: [] };
  const provider = {
    async extract(chunk) {
      if (chunk === 'ok') return complete;
      if (chunk === 'limit')
        throw new LimitError('response ended at the output limit');
      if (chunk === 'timeout')
        throw new DOMException('request deadline', 'TimeoutError');
      throw new LimitError('malformed response');
    },
  };
  guard.wrap(provider, LimitError);
  assert.equal(await provider.extract('ok'), complete);
  for (const omitted of ['limit', 'timeout']) {
    assert.deepEqual(await provider.extract(omitted), {
      entities: [],
      relations: [],
    });
  }
  await assert.rejects(provider.extract('invalid'), /malformed response/u);
  assert.deepEqual(guard.snapshot(), {
    maxTokens: 768,
    requestMs: 35000,
    complete: 1,
    outputLimit: 1,
    timeout: 1,
  });
});
