import { ServiceUnavailableException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { HealthController } from './health.controller';

vi.mock('node:fs', () => ({ readFileSync: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

it('keeps the build revision fixed for the life of the process', () => {
  const revision = 'c'.repeat(40);
  vi.mocked(readFileSync).mockReturnValueOnce(`${revision}\n`);
  const controller = new HealthController();
  vi.mocked(readFileSync).mockReturnValue('broken');
  expect(controller.getRelease()).toEqual({ revision });
  expect(controller.getHealth()).toMatchObject({ status: 'ok' });
  expect(readFileSync).toHaveBeenCalledOnce();
});

it('does not damage liveness when the release marker is missing or invalid', () => {
  vi.mocked(readFileSync)
    .mockImplementationOnce(() => {
      throw new Error('missing');
    })
    .mockReturnValueOnce(`${'c'.repeat(40)}\n\n`);
  for (const controller of [new HealthController(), new HealthController()]) {
    expect(controller.getHealth()).toMatchObject({ status: 'ok' });
    expect(() => controller.getRelease()).toThrow(ServiceUnavailableException);
  }
});
