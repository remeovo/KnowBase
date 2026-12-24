const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { measureInChild } = require('./fixed-arrival-process.cjs');

test('sends authenticated requests from a separate process and records HTTP outcomes', async (t) => {
  const server = createServer((request, response) => {
    if (request.headers.authorization !== 'Bearer fixture') {
      response.writeHead(401).end();
      return;
    }
    const query = new URL(request.url, 'http://127.0.0.1').searchParams.get(
      'query',
    );
    if (query === 'invalid') {
      response
        .writeHead(200, { 'cache-control': 'private, no-store' })
        .end('{');
      return;
    }
    if (query === 'error') {
      response.writeHead(503).end();
      return;
    }
    response
      .writeHead(200, { 'cache-control': 'private, no-store' })
      .end(JSON.stringify({ items: [], query }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const result = await measureInChild(
    { rate: 2, durationMs: 1500, maxInFlight: 4 },
    ['Inbox', 'invalid', 'error'].map((query) => ({
      url: `http://127.0.0.1:${server.address().port}/graph/search?query=${query}`,
      headers: { authorization: 'Bearer fixture' },
      query,
    })),
  );
  assert.equal(result.scheduled, 3);
  assert.equal(result.missedSchedule + result.clientLimit, 0);
  const [good, invalid, error] = result.samples.sort(
    (left, right) => left.sequence - right.sequence,
  );
  assert.deepEqual(good.body, { items: [], query: 'Inbox' });
  assert.equal(invalid.outcome, 'invalid');
  assert.equal(error.outcome, 'httpError');
});

test('does not send to a non-loopback load target', async () => {
  await assert.rejects(
    measureInChild({ rate: 1, durationMs: 1000, maxInFlight: 1 }, [
      { url: 'http://192.0.2.1/graph/search' },
    ]),
  );
});
