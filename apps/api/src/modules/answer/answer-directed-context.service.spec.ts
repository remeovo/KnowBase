import { afterEach, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { AnswerContextService } from './answer-context.service';
import { AnswerDirectedContextService } from './answer-directed-context.service';
import { AnswerPromptService } from './answer-prompt.service';
import { source } from './answer.fixture';
import type { AuthUser } from '../auth/auth.types';

function fixture(
  config = new ConfigService({ RAG_DIRECTED_ROUTE_EVIDENCE: 'true' }),
) {
  const context = new AnswerContextService(new AnswerPromptService());
  const primary = source('primary', '保留的原文。');
  const path = [
    source('first', '路径上的第一段。'),
    source('second', '路径上的第二段。'),
  ];
  const read = vi.fn().mockResolvedValue(path);
  const service = new AnswerDirectedContextService(
    config,
    { read } as any,
    context,
  );
  const question = 'AtlasDesk 到 NorthVault 的路径是什么？';
  return {
    context,
    primary,
    path,
    read,
    service,
    question,
    user: { id: 'reader' } as AuthUser,
  };
}

it('adds a complete path without replacing primary evidence', async () => {
  const { context, primary, path, service, question, user } = fixture();
  const base = context.build(question, [primary]);
  expect((await service.supplement(question, base, user)).items).toEqual([
    primary,
    ...path,
  ]);
});

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, 'false', 'TRUE', '1'])(
  'keeps the baseline without reading routes when the flag is %s',
  async (flag) => {
    vi.stubEnv('RAG_DIRECTED_ROUTE_EVIDENCE', flag);
    const { context, primary, read, service, question, user } = fixture(
      new ConfigService(),
    );
    const base = context.build(question, [primary]);
    expect(await service.supplement(question, base, user)).toBe(base);
    expect(read).not.toHaveBeenCalled();
  },
);

it('keeps the baseline when route readback fails', async () => {
  const { context, primary, read, service, question, user } = fixture();
  const base = context.build(question, [primary]);
  read.mockRejectedValueOnce(Error('unavailable'));
  expect(await service.supplement(question, base, user)).toBe(base);
});

it('keeps the baseline when route readback exceeds its budget', async () => {
  vi.useFakeTimers();
  try {
    const { context, primary, path, read, service, question, user } = fixture();
    const base = context.build(question, [primary]);
    let finishRead: (value: typeof path) => void = () => {};
    read.mockImplementationOnce(
      () => new Promise((resolve) => (finishRead = resolve)),
    );
    const selected = service.supplement(question, base, user);
    await vi.advanceTimersByTimeAsync(2000);
    expect(read.mock.calls[0][2]?.aborted).toBe(true);
    expect(await selected).toBe(base);
    finishRead(path);
    expect(base.items).toEqual([primary]);
  } finally {
    vi.useRealTimers();
  }
});

it('does not admit half of a path when there is only one free slot', async () => {
  const { context, service, question, user } = fixture();
  const base = context.build(
    question,
    Array.from({ length: 9 }, (_, index) => source(`base-${index}`, '原文。')),
    { maxItems: 9 },
  );
  expect(await service.supplement(question, base, user)).toBe(base);
});
