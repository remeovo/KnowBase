const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');

const monotonicClock = { now: () => performance.now(), sleep };

async function measureFixedArrival(
  { rate, durationMs, maxInFlight },
  send,
  clock = monotonicClock,
) {
  for (const value of [rate, durationMs, maxInFlight])
    assert.ok(Number.isSafeInteger(value) && value > 0);
  const scheduled = Math.floor((rate * durationMs) / 1000);
  assert.ok(Number.isSafeInteger(scheduled) && scheduled > 0);
  const intervalMs = 1000 / rate;
  const started = clock.now();
  const pending = new Set();
  const samples = [];
  const dispatchLag = [];
  const failures = [];
  let missedSchedule = 0;
  let clientLimit = 0;
  let peakInFlight = 0;

  for (let sequence = 0; sequence < scheduled; sequence++) {
    const due = started + sequence * intervalMs;
    let now = clock.now();
    while (now < due) {
      await clock.sleep(Math.ceil(due - now));
      now = clock.now();
    }
    if (now >= due + intervalMs || now >= started + durationMs) {
      missedSchedule++;
      continue;
    }
    if (pending.size >= maxInFlight) {
      clientLimit++;
      continue;
    }
    dispatchLag.push(Math.round(now - due));
    const request = (async () => send(sequence))()
      .then(
        (sample) => samples.push(sample),
        (error) => failures.push(error),
      )
      .finally(() => pending.delete(request));
    pending.add(request);
    peakInFlight = Math.max(peakInFlight, pending.size);
  }
  await Promise.all(pending);
  if (failures.length)
    throw new AggregateError(failures, 'Load request failed');
  return {
    samples,
    scheduled,
    missedSchedule,
    clientLimit,
    dispatchLag,
    peakInFlight,
    elapsedMs: Math.max(durationMs, clock.now() - started),
  };
}

module.exports = { measureFixedArrival };
