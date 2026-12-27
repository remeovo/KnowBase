import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  chartCalibrationOptions,
  chartScripts,
} from './chart-calibration.options';

const maxBytes = 256 * 1024;
type Options = NonNullable<ReturnType<typeof chartCalibrationOptions>>;

async function runChild(
  command: string,
  args: string[],
  directory: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  let closed!: Promise<void>;
  const output = new Promise<string>((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        cwd: directory,
        env,
        signal,
        maxBuffer: maxBytes,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    closed = new Promise((done) => child.once('close', () => done()));
  });
  try {
    return await output;
  } finally {
    await closed;
  }
}

export async function runChartCalibration(
  bytes: Buffer,
  options: Options,
  signal: AbortSignal,
): Promise<unknown> {
  const scripts = chartScripts();
  if (!scripts) throw new Error('Chart scripts are missing');
  const directory = await mkdtemp(join(tmpdir(), 'knowbase-chart-'));
  try {
    const image = join(directory, 'input.png');
    const ocr = join(directory, 'ocr.json');
    await writeFile(image, bytes, { mode: 0o600, signal });
    const text = await runChild(
      options.python,
      [join(scripts, 'chart-ocr.py'), image],
      directory,
      {
        MINERU_HOME: options.modelHome,
        PYTHONUTF8: '1',
        PYTHONNOUSERSITE: '1',
        OMP_NUM_THREADS: '2',
        OPENBLAS_NUM_THREADS: '2',
      },
      signal,
    );
    await writeFile(ocr, text, { mode: 0o600, signal });
    const candidate = await runChild(
      process.execPath,
      [join(scripts, 'chart-calibration.cjs'), image, ocr],
      directory,
      {},
      signal,
    );
    return JSON.parse(candidate) as unknown;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
