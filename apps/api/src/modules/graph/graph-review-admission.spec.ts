import { expect, it } from 'vitest';
import { GraphReviewAdmission } from './graph-review-admission';

const signal = () => new AbortController().signal;

it('hands available review slots to waiters in arrival order', async () => {
  const admission = new GraphReviewAdmission();
  const active = await Promise.all(
    Array.from({ length: 8 }, () => admission.acquire(signal())),
  );
  const started: string[] = [];
  const first = admission.acquire(signal()).then((release) => {
    started.push('first');
    return release;
  });
  const second = admission.acquire(signal()).then((release) => {
    started.push('second');
    return release;
  });
  expect(admission.snapshot().admitted).toBe(8);
  active[0]!();
  const release = await first;
  expect(started).toEqual(['first']);
  release!();
  const releaseSecond = await second;
  expect(started).toEqual(['first', 'second']);
  releaseSecond!();
  for (const finish of active.slice(1)) finish!();
  expect(admission.snapshot()).toEqual({
    admitted: 10,
    queueFull: 0,
    queueExpired: 0,
  });
});

it('removes cancelled waiters without taking a slot or blocking the next waiter', async () => {
  const admission = new GraphReviewAdmission();
  const active = await Promise.all(
    Array.from({ length: 8 }, () => admission.acquire(signal())),
  );
  const controller = new AbortController();
  const cancelled = admission.acquire(controller.signal);
  const next = admission.acquire(signal());
  controller.abort();
  expect(await cancelled).toBeUndefined();
  expect(await admission.acquire(controller.signal)).toBeUndefined();
  active[0]!();
  const release = await next;
  expect(release).toBeTypeOf('function');
  release!();
  for (const finish of active.slice(1)) finish!();
  expect(admission.snapshot()).toEqual({
    admitted: 9,
    queueFull: 0,
    queueExpired: 0,
  });
});
