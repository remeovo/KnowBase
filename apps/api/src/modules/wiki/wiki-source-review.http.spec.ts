import { type INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { UserRole } from '../users/entities/user.entity';
import { WikiSourceReviewController } from './wiki-source-review.controller';
import {
  AcknowledgeWikiSourceReviewDto,
  WikiSourceReviewCursorDto,
} from './wiki-source-review.dto';
import { WikiSourceReviewService } from './wiki-source-review.service';
import type { WikiSourceReviewStore } from './wiki-source-review.store';
import { WikiTelemetryService } from './wiki-telemetry.service';

let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
});

it('validates review cursors and only acknowledges the current visible change', async () => {
  const user = { id: randomUUID(), role: UserRole.MEMBER };
  const pageId = randomUUID();
  const revision = 1;
  const fingerprint = 'a'.repeat(64);
  const item = {
    pageId,
    revision,
    fingerprint,
    view: 'draft',
    reasons: ['index_changed'],
  };
  const candidate = { ...item, stateVersion: 2 };
  const list = vi
    .fn()
    .mockResolvedValue({ candidates: [candidate], next: null });
  const find = vi.fn().mockResolvedValue(candidate);
  const acknowledge = vi.fn().mockResolvedValue(true);
  Reflect.defineMetadata(
    'design:paramtypes',
    [WikiSourceReviewService, WikiTelemetryService],
    WikiSourceReviewController,
  );
  Reflect.defineMetadata(
    'design:paramtypes',
    [WikiSourceReviewCursorDto, Object, Object],
    WikiSourceReviewController.prototype,
    'list',
  );
  Reflect.defineMetadata(
    'design:paramtypes',
    [String, AcknowledgeWikiSourceReviewDto, Object],
    WikiSourceReviewController.prototype,
    'acknowledge',
  );
  const module = await Test.createTestingModule({
    controllers: [WikiSourceReviewController],
    providers: [
      { provide: WikiTelemetryService, useValue: new WikiTelemetryService() },
      {
        provide: WikiSourceReviewService,
        useValue: new WikiSourceReviewService({
          list,
          find,
          acknowledge,
        } as unknown as WikiSourceReviewStore),
      },
    ],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalGuards({
    canActivate(context) {
      context.switchToHttp().getRequest().user = user;
      return true;
    },
  });
  await app.listen(0, '127.0.0.1');
  const path = `${await app.getUrl()}/wiki/source-reviews`;
  for (const suffix of [
    `?before=${pageId}`,
    '?revision=1',
    `?before=${pageId}&revision=0`,
  ]) {
    expect((await fetch(`${path}${suffix}`)).status).toBe(400);
  }
  expect(list).not.toHaveBeenCalled();
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  const response = await fetch(`${path}?before=${pageId}&revision=1`);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ items: [item], next: null });
  expect(list).toHaveBeenCalledWith(user, { pageId, revision });
  const event = JSON.parse(log.mock.lastCall?.[0]);
  expect(event).toMatchObject({
    event: 'wiki.operation.completed',
    operation: 'source_reviews',
    requestId: response.headers.get('x-request-id'),
    review: {
      returned: 1,
      hasMore: false,
      reasons: {
        deleted: 0,
        unpublished: 0,
        revision_changed: 0,
        index_changed: 1,
      },
    },
  });
  expect(JSON.stringify(event)).not.toContain(pageId);
  expect(JSON.stringify(event)).not.toContain(fingerprint);

  const submit = (input: { revision: number; fingerprint: string }) =>
    fetch(`${path}/${pageId}/acknowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  expect((await submit({ revision, fingerprint: 'bad' })).status).toBe(400);
  expect(find).not.toHaveBeenCalled();
  expect((await submit({ revision, fingerprint: 'b'.repeat(64) })).status).toBe(
    409,
  );
  find.mockResolvedValueOnce(undefined);
  expect((await submit({ revision, fingerprint })).status).toBe(404);
  expect(acknowledge).not.toHaveBeenCalled();
  acknowledge.mockResolvedValueOnce(false);
  expect((await submit({ revision, fingerprint })).status).toBe(409);
  expect(await (await submit({ revision, fingerprint })).json()).toEqual({
    status: 'acknowledged',
  });
  expect(find).toHaveBeenLastCalledWith(user, pageId, revision);
  expect(acknowledge).toHaveBeenLastCalledWith(candidate, user.id);
});
