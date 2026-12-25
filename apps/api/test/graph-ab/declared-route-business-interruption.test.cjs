const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { withInterruption } = require('./declared-route-business-run.cjs');
const { measure, measureLoad } = require('./declared-route-pilot-run.cjs');
const { limits } = require('./declared-route-pilot.cjs');
const { publish } = require('./retrieve.cjs');

const flow = {
  id: 'synthetic',
  question: 'Where do synthetic notifications go?',
  textQualifier: 'Orion, Inbox and Vault',
  request: {
    fromId: 'orion.inbox',
    toId: 'orion.vault',
    kind: 'forwards-to',
  },
  documents: ['synthetic-first', 'synthetic-second'],
};

test('the first interruption wins and listeners are removed after failure', async () => {
  const events = new EventEmitter();
  await assert.rejects(
    withInterruption(async (signal) => {
      events.emit('SIGINT');
      events.emit('SIGTERM');
      assert.equal(signal.reason, 'SIGINT');
      signal.throwIfAborted();
    }, events),
    (reason) => reason === 'SIGINT',
  );
  assert.equal(events.listenerCount('SIGINT'), 0);
  assert.equal(events.listenerCount('SIGTERM'), 0);
});

test('cancelled publication refuses a new upload', async () => {
  const signal = AbortSignal.abort('SIGTERM');
  const noUpload = () => assert.fail('Unexpected upload');
  await assert.rejects(
    publish(
      { owner: noUpload },
      { documents: { synthetic: 'fabricated' } },
      {},
      null,
      { signal },
    ),
    (reason) => reason === 'SIGTERM',
  );
});

test('cancellation while waiting for active indexes stops instead of admitting an incomplete snapshot', async () => {
  const controller = new AbortController();
  const owner = async (method, route) => {
    if (method === 'POST' && route === '/documents') return { id: 'fixture' };
    if (method === 'GET')
      return { ingestion: { task: { state: 'completed' } } };
  };
  let scans = 0;
  const env = {
    source: {
      query: async () => {
        scans++;
        return [{ pipeline: 'rag', total: 1 }];
      },
    },
  };
  await assert.rejects(
    publish(
      { owner, admin: async () => {} },
      { documents: { synthetic: 'fabricated' }, restricted: [] },
      env,
      () => assert.fail('Unexpected dead letter'),
      {
        signal: controller.signal,
        onIndexProgress(progress) {
          assert.deepEqual(progress.active, { rag: 1, kg: 0 });
          controller.abort('SIGINT');
        },
      },
    ),
    (reason) => reason === 'SIGINT',
  );
  assert.equal(scans, 1);
});

test('an interruption between query arms stops before the next request', async () => {
  const controller = new AbortController();
  let requests = 0;
  const actors = {
    reader: async () => {
      requests++;
      controller.abort('SIGINT');
    },
  };
  await assert.rejects(
    measure(flow, { actors, data: { topK: 3 }, signal: controller.signal }, 0),
    (reason) => reason === 'SIGINT',
  );
  assert.equal(requests, 1);
});

test('interrupted load stops dispatching and drains every in-flight request before rejecting', async () => {
  const controller = new AbortController();
  const target = { concurrency: 3, concurrentRequests: 8 };
  const pending = [];
  const scheduled = Promise.withResolvers();
  let requests = 0;
  const reader = async () => {
    if (++requests <= limits.sequentialRequests) return { hops: [] };
    const request = Promise.withResolvers();
    pending.push(request);
    if (pending.length === target.concurrency) scheduled.resolve();
    return request.promise;
  };
  const load = measureLoad(
    { flows: [flow] },
    reader,
    {},
    target,
    controller.signal,
  );
  let settled = false;
  void load.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const stopped = assert.rejects(load, (reason) => reason === 'SIGTERM');
  await scheduled.promise;
  controller.abort('SIGTERM');
  for (const request of pending.slice(0, -1)) request.resolve({ hops: [] });
  await nextTurn();
  assert.equal(settled, false);
  pending.at(-1).resolve({ hops: [] });
  await stopped;
  assert.equal(requests, limits.sequentialRequests + target.concurrency);
});
