import {
  access,
  chmod,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runChartCalibration } from './chart-calibration.runner';

it('kills an aborted OCR process and removes its private workspace', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'chart-test-'));
  const python = join(fixture, 'fake-python');
  const record = join(fixture, 'started');
  const controller = new AbortController();
  let finished: Promise<unknown> | undefined;
  try {
    await writeFile(
      python,
      '#!/bin/sh\nprintf "%s\\n%s\\n" "$$" "$PWD" > "$MINERU_HOME/started"\nexec /bin/sleep 30\n',
    );
    await chmod(python, 0o700);
    const running = runChartCalibration(
      Buffer.from('test'),
      { python, modelHome: fixture, revision: 'fixture', timeout: 1000 },
      controller.signal,
    );
    finished = running.catch(() => undefined);
    const [pid, work] = await vi.waitFor(
      async () => {
        const payload = await readFile(record, 'utf8');
        expect(payload).toMatch(/^\d+\n[^\n]+\n$/u);
        return payload.trimEnd().split('\n');
      },
      { timeout: 5000 },
    );
    controller.abort(
      new DOMException('Test deadline exceeded', 'TimeoutError'),
    );
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(() => process.kill(Number(pid), 0)).toThrow();
    await expect(access(work)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    controller.abort();
    await finished;
    await rm(fixture, { recursive: true, force: true });
  }
}, 8000);
