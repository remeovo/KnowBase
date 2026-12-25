import {
  type INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { UserRole } from '../users/entities/user.entity';
import type { WikiPageStore } from './wiki-page.store';
import { WikiReviewScheduleController } from './wiki-review-schedule.controller';
import {
  SaveWikiReviewScheduleDto,
  WikiDueReviewCursorDto,
  WikiReviewScheduleVersionDto,
} from './wiki-review-schedule.dto';
import {
  WikiReviewScheduleService,
  wikiReviewDay,
} from './wiki-review-schedule.service';
import type { WikiReviewScheduleStore } from './wiki-review-schedule.store';
import type { WikiSourcesService } from './wiki-sources.service';

let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

it('starts the calendar day at midnight in Beijing', () => {
  expect(wikiReviewDay(new Date('2026-12-25T15:59:59Z'))).toBe('2026-12-25');
  expect(wikiReviewDay(new Date('2026-12-25T16:00:00Z'))).toBe('2026-12-26');
});

it('validates dates and versions, verifies sources and returns only visible reminders', async () => {
  const user = { id: randomUUID(), role: UserRole.MEMBER };
  const page = {
    id: randomUUID(),
    authorId: user.id,
    stateVersion: 4,
    revision: 2,
    title: 'Visible title',
    inputSources: [],
  };
  const candidate = {
    pageId: page.id,
    stateVersion: page.stateVersion,
    revision: page.revision,
    dueOn: wikiReviewDay(),
  };
  const schedule = {
    dueOn: candidate.dueOn,
    scheduleVersion: 1,
    reviewedRevision: null,
    reviewedAt: null,
  };
  const findSchedule = vi.fn().mockResolvedValue(schedule);
  const due = vi.fn().mockResolvedValue([candidate]);
  const change = vi.fn().mockResolvedValue(schedule);
  const find = vi.fn().mockResolvedValue(page);
  const publications = vi.fn().mockResolvedValue([page]);
  const assertCurrent = vi.fn().mockResolvedValue(undefined);
  const visible = vi.fn().mockResolvedValue(true);
  const service = new WikiReviewScheduleService(
    { find: findSchedule, due, change } as unknown as WikiReviewScheduleStore,
    { find, publications } as unknown as WikiPageStore,
    {
      assertCurrent,
      visibilityCheck: () => visible,
    } as unknown as WikiSourcesService,
  );
  Reflect.defineMetadata(
    'design:paramtypes',
    [WikiReviewScheduleService],
    WikiReviewScheduleController,
  );
  for (const [method, params] of [
    ['save', [String, SaveWikiReviewScheduleDto, Object]],
    ['complete', [String, WikiReviewScheduleVersionDto, Object]],
    ['due', [WikiDueReviewCursorDto, Object]],
  ] as const)
    Reflect.defineMetadata(
      'design:paramtypes',
      params,
      WikiReviewScheduleController.prototype,
      method,
    );
  const module = await Test.createTestingModule({
    controllers: [WikiReviewScheduleController],
    providers: [{ provide: WikiReviewScheduleService, useValue: service }],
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
  const path = `${await app.getUrl()}/wiki/review-schedules`;
  const submit = (action: string, body: object) =>
    fetch(`${path}/${page.id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const versions = { stateVersion: page.stateVersion, scheduleVersion: 0 };
  for (const dueOn of [
    undefined,
    '2027-02-29',
    '2027-01-01T00:00:00Z',
    '2000-01-01',
  ]) {
    expect((await submit('schedule', { ...versions, dueOn })).status).toBe(400);
  }
  expect((await fetch(`${path}?afterDate=${candidate.dueOn}`)).status).toBe(
    400,
  );
  expect(
    (await fetch(`${path}?afterId=${page.id}&afterDate=0000-01-01`)).status,
  ).toBe(400);
  expect(change).not.toHaveBeenCalled();
  const context = await fetch(`${path}/${page.id}`);
  expect(context.headers.get('cache-control')).toBe('private, no-store');
  expect(await context.json()).toMatchObject({
    dueOn: candidate.dueOn,
    stateVersion: page.stateVersion,
    revision: 2,
  });
  expect(
    (await submit('schedule', { ...versions, dueOn: candidate.dueOn })).status,
  ).toBe(201);
  expect(change).toHaveBeenLastCalledWith(page.id, page.stateVersion, 0, {
    dueOn: candidate.dueOn,
  });

  const inbox = await fetch(path);
  expect(await inbox.json()).toMatchObject({
    items: [{ pageId: page.id, title: page.title, revision: 2 }],
    next: null,
  });
  expect(await (await fetch(`${path}/reminder`)).json()).toEqual({ due: true });
  visible.mockResolvedValue(false);
  expect(await (await fetch(`${path}/reminder`)).json()).toEqual({
    due: false,
  });
  expect((await (await fetch(path)).json()).items).toEqual([]);
  assertCurrent.mockRejectedValueOnce(new NotFoundException());
  expect((await submit('complete', versions)).status).toBe(404);
  expect(change).toHaveBeenCalledOnce();
  change.mockResolvedValueOnce(undefined);
  expect(
    (await submit('complete', { ...versions, scheduleVersion: 1 })).status,
  ).toBe(409);
  expect(change).toHaveBeenLastCalledWith(page.id, page.stateVersion, 1, {
    reviewedBy: user.id,
  });
  find.mockResolvedValueOnce({ ...page, authorId: randomUUID() });
  expect((await fetch(`${path}/${page.id}`)).status).toBe(404);
});
