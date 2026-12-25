const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { measureFixedArrival } = require('./fixed-arrival.cjs');

async function readGraphResponse(url, headers, query, sequence) {
  const start = performance.now();
  let response;
  let payload;
  try {
    response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(7000),
    });
    payload = await response.text();
  } catch {
    return {
      query,
      sequence,
      outcome: 'requestError',
      ms: Math.round(performance.now() - start),
    };
  }
  const sample = { query, sequence, ms: Math.round(performance.now() - start) };
  if (response.status !== 200) return { ...sample, outcome: 'httpError' };
  if (response.headers.get('cache-control') !== 'private, no-store')
    return { ...sample, outcome: 'invalid' };
  try {
    return { ...sample, body: JSON.parse(payload) };
  } catch {
    return { ...sample, outcome: 'invalid' };
  }
}

function measureInProcess(settings, requests) {
  assert.ok(requests.length > 0);
  for (const { url } of requests) {
    const address = new URL(url);
    assert.equal(address.origin, `http://127.0.0.1:${address.port}`);
    assert.equal(address.pathname, '/graph/search');
  }
  return measureFixedArrival(settings, (sequence) => {
    const { url, headers, query } = requests[sequence % requests.length];
    return readGraphResponse(url, headers, query, sequence);
  });
}

function measureInChild(settings, requests) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [__filename],
      { timeout: settings.durationMs + 12_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify({ settings, requests }));
  });
}

async function main() {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  const { settings, requests } = JSON.parse(input);
  process.stdout.write(
    JSON.stringify(await measureInProcess(settings, requests)),
  );
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });

module.exports = { measureInChild, readGraphResponse };
