import { Logger } from '@nestjs/common';
import { afterEach, expect, it, vi } from 'vitest';
import { runWithAnswerDeadline } from '../answer/answer-execution';
import { observeAsyncStage } from '../observability/answer-telemetry';
import {
  captureModelResponse,
  observeModelCall,
} from '../observability/model-call-telemetry';
import { WikiTelemetryService } from './wiki-telemetry.service';

afterEach(() => vi.restoreAllMocks());

it('emits one cancellation result and ignores a model that completes after disconnect', async () => {
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const signal = new AbortController();
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  let late: Promise<void> | undefined;
  const response = new WikiTelemetryService().observeDraft(
    'rebuild',
    'fixture',
    () =>
      runWithAnswerDeadline(async () => {
        late = observeAsyncStage('wiki.generate', () =>
          observeModelCall('fixture-model', async () => {
            entered();
            await slow;
            captureModelResponse({
              usage_metadata: { input_tokens: 99, output_tokens: 99 },
            });
          }),
        );
        return late;
      }, signal.signal),
  );
  await ready;
  signal.abort();
  await expect(response).rejects.toMatchObject({ code: 'ANSWER_CANCELLED' });
  release();
  await late;
  expect(warn).toHaveBeenCalledOnce();
  expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({
    requestId: 'fixture',
    event: 'wiki.operation.failed',
    errorCode: 'ANSWER_CANCELLED',
    stage: 'wiki.generate',
    modelCalls: 1,
    usage: { unknownCalls: 1, completeCalls: 0 },
  });
  const model = log.mock.calls
    .map(([message]) => JSON.parse(message))
    .filter(({ event }) => event === 'wiki.operation.model');
  expect(model).toEqual([
    expect.objectContaining({
      outcome: 'interrupted',
      usage: { inputTokens: null, outputTokens: null, totalTokens: null },
    }),
  ]);
});

it('a failed log sink never changes the business result', async () => {
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {
    throw Error('Broken sink');
  });
  const result = { items: [], next: null };
  await expect(
    new WikiTelemetryService().observeSourceReviews(
      'fixture',
      async () => result,
    ),
  ).resolves.toBe(result);
});
