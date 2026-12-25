const assert = require('node:assert/strict');
const { test } = require('node:test');
const { observeDirectedRead } = require('./directed-read-observation.cjs');

test('marks a timeout before a stalled read settles and ignores late proof', async () => {
  const controller = new AbortController();
  const observation = { proved: [], failure: null };
  const { promise, resolve } = Promise.withResolvers();
  const read = observeDirectedRead(
    observation,
    controller.signal,
    () => promise,
  );
  controller.abort();
  const timedOut = {
    proved: [],
    failure: 'timeout',
    timeoutSource: 'route-budget',
  };
  assert.deepEqual(observation, timedOut);
  resolve([{ chunkId: 'late' }]);
  await read;
  assert.deepEqual(observation, timedOut);
});

test('records first-read proof and separates empty results from service errors', async () => {
  const controller = new AbortController();
  const observation = { proved: [], failure: null };
  const items = [{ chunkId: 'original' }];
  await observeDirectedRead(observation, controller.signal, async () => items);
  controller.abort();
  assert.deepEqual(observation, { proved: items, failure: null });

  const empty = { proved: [], failure: null };
  await observeDirectedRead(empty, undefined, async () => []);
  assert.deepEqual(empty, { proved: [], failure: null });
  await assert.rejects(
    observeDirectedRead(empty, undefined, async () => {
      throw new Error('unavailable');
    }),
    /unavailable/u,
  );
  assert.deepEqual(empty, { proved: [], failure: 'read-failed' });
});

test('distinguishes Neo4j query timeout from the whole route budget', async () => {
  const observation = { proved: [], failure: null };
  const error = Object.assign(new Error('terminated'), {
    code: 'Neo.ClientError.Transaction.TransactionTimedOut',
  });
  await assert.rejects(
    observeDirectedRead(observation, undefined, async () => {
      throw error;
    }),
    (failure) => failure === error,
  );
  assert.deepEqual(observation, {
    proved: [],
    failure: 'timeout',
    timeoutSource: 'neo4j-query',
  });
});
