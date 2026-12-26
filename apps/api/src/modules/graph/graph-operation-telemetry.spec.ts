import { Logger, NotFoundException } from '@nestjs/common';
import { afterEach, expect, it, vi } from 'vitest';
import { GraphOperationTelemetry } from './graph-operation-telemetry';

afterEach(() => vi.restoreAllMocks());

it('records only the authorized result count and correlates by request ID', async () => {
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  const result = {
    items: [{ title: 'private title', documentId: 'private id' }],
  };
  await expect(
    new GraphOperationTelemetry().observe(
      'search',
      'fixture-id',
      async () => result,
    ),
  ).resolves.toBe(result);
  expect(log).toHaveBeenCalledOnce();
  const message = String(log.mock.lastCall?.[0]);
  expect(JSON.parse(message)).toMatchObject({
    event: 'graph.operation.completed',
    requestId: 'fixture-id',
    operation: 'search',
    returned: 1,
    latencyMs: expect.any(Number),
  });
  expect(message).not.toContain('private');
});

it('classifies errors without payloads and isolates a failing sink', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const error = new NotFoundException('private endpoints');
  const telemetry = new GraphOperationTelemetry();
  const run = async () => {
    throw error;
  };
  await expect(telemetry.observe('route', 'fixture-id', run)).rejects.toBe(
    error,
  );
  const message = String(warn.mock.lastCall?.[0]);
  expect(JSON.parse(message)).toMatchObject({
    event: 'graph.operation.failed',
    requestId: 'fixture-id',
    errorCode: 'NOT_AVAILABLE',
  });
  expect(message).not.toContain('private');
  warn.mockImplementation(() => {
    throw new Error('unavailable sink');
  });
  await expect(telemetry.observe('route', 'fixture-id', run)).rejects.toBe(
    error,
  );
});
