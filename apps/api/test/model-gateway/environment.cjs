const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const fs = require('node:fs/promises');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
async function startGateway({
  upstream,
  key = 'sk-m3-local-gateway-only',
  output,
  python = process.env.M3_GATEWAY_PYTHON,
  configFile = 'services/model-gateway/config.json',
  environment = {},
}) {
  if (!python)
    throw Error('M3_GATEWAY_PYTHON must point to the pinned Python runtime');
  const { stdout: version } = await promisify(execFile)(python, [
    '-c',
    'import sys,importlib.metadata; assert sys.version_info[:2] == (3,12); print(importlib.metadata.version("litellm"))',
  ]);
  if (version.trim() !== '1.112.0') throw Error('Unexpected LiteLLM version');
  await fs.mkdir(output, { recursive: true });
  const listener = createServer();
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const log = await fs.open(path.join(output, 'gateway.log'), 'w', 0o600);
  const executable = path.join(path.dirname(python), 'litellm');
  const child = spawn(
    executable,
    [
      '--config',
      path.resolve(configFile),
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--num_workers',
      '1',
    ],
    {
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: 'm3-test-upstream-relay',
        DEEPSEEK_BASE_URL: upstream,
        LITELLM_MASTER_KEY: key,
        LITELLM_TELEMETRY: 'False',
        LITELLM_LOCAL_MODEL_COST_MAP: 'True',
        LITELLM_LOG: 'CRITICAL',
        ...environment,
      },
      stdio: ['ignore', log.fd, log.fd],
    },
  );
  const origin = `http://127.0.0.1:${port}`;
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        delay(5000),
      ]);
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL');
    }
    await log.close();
  };
  try {
    for (let i = 0; i < 180; i++) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error('Gateway exited before readiness');
      try {
        const r = await fetch(origin + '/health/liveliness', {
          signal: AbortSignal.timeout(1000),
        });
        if (r.ok) return { origin, key, close };
      } catch {}
      await delay(500);
    }
    throw Error('Gateway readiness timed out');
  } catch (e) {
    await close();
    throw e;
  }
}
module.exports = { startGateway };
