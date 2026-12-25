const assert = require('node:assert/strict');
const { test } = require('node:test');
const { measureFixedArrival } = require('./fixed-arrival.cjs');

const settings = { rate: 10, durationMs: 400, maxInFlight: 2 };

function clock(extraDelay = 0) {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms + extraDelay;
    },
  };
}

test('sends at fixed times independently of earlier responses and bounds in-flight requests', async () => {
  const time = clock();
  const release = Promise.withResolvers();
  const times = [];
  const result = await measureFixedArrival(
    settings,
    async (sequence) => {
      times.push(time.now());
      if (sequence === 1) setImmediate(release.resolve);
      await release.promise;
      return sequence;
    },
    time,
  );
  assert.deepEqual(times, [0, 100]);
  assert.deepEqual(result.samples, [0, 1]);
  assert.equal(result.clientLimit, 2);
  assert.equal(result.missedSchedule, 0);
  assert.equal(result.peakInFlight, 2);
});

test('counts missed opportunities without sending a catch-up burst', async () => {
  const result = await measureFixedArrival(
    settings,
    async (sequence) => sequence,
    clock(120),
  );
  assert.deepEqual(result.samples, [0, 2]);
  assert.equal(result.scheduled, 4);
  assert.equal(result.missedSchedule, 2);
  assert.equal(result.clientLimit, 0);
  assert.deepEqual(result.dispatchLag, [0, 20]);
});

test('rejects invalid settings and drains all work before reporting rejected sends', async () => {
  await assert.rejects(measureFixedArrival({ ...settings, rate: 0 }, () => {}));
  let drained = false;
  await assert.rejects(
    measureFixedArrival(
      settings,
      async (sequence) => {
        if (sequence === 0) throw Error('send failed');
        await new Promise((resolve) => setImmediate(resolve));
        drained = true;
      },
      clock(),
    ),
    { name: 'AggregateError' },
  );
  assert.equal(drained, true);
});
