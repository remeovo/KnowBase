const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { parseArgs, parseEnv } = require('node:util');
const { Worker } = require('node:worker_threads');
const {
  validRevision,
  targetUrl,
  verifyArtifact,
} = require('./release/artifacts.cjs');

const baseDependencies = [
  'postgres',
  'mongodb',
  'elasticsearch',
  'objectStorage',
  'rabbitmq',
  'neo4j',
];

function dependency(
  work,
  workerPath = join(__dirname, 'release/probe-worker.cjs'),
) {
  return new Promise((resolve) => {
    const worker = new Worker(workerPath, {
      workerData: work,
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().then(
        () => resolve(result),
        () => resolve(result),
      );
    };
    const timer = setTimeout(
      () => finish({ status: 'failed', reason: 'timeout' }),
      work.timeout,
    );
    worker.once('message', finish);
    worker.once('error', () =>
      finish({ status: 'failed', reason: 'unavailable' }),
    );
    worker.once('exit', () =>
      finish({ status: 'failed', reason: 'unavailable' }),
    );
  });
}

function reportResult({ status, reason, missing, revision, httpStatus }) {
  return {
    status,
    ...(reason ? { reason } : {}),
    ...(missing ? { missing } : {}),
    ...(revision ? { revision } : {}),
    ...(httpStatus ? { httpStatus } : {}),
  };
}

async function verify(options, probe = dependency) {
  const { revision, api, web, config, timeout } = options;
  const backend = config.RAG_VECTOR_BACKEND ?? 'milvus';
  const check = (name, collection) =>
    probe({ name, config, timeout, collection });
  const postgres = check('postgres');
  const results = await Promise.all([
    verifyArtifact('api', api, revision, timeout),
    verifyArtifact('web', web, revision, timeout),
    ...baseDependencies.map((name) =>
      name === 'postgres' ? postgres : check(name),
    ),
    postgres.then((result) => {
      if (backend === 'elasticsearch')
        return { status: 'skipped', reason: 'legacy_vector_backend' };
      return result.collection
        ? check('milvus', result.collection)
        : { status: 'failed', reason: 'vector_route_unverified' };
    }),
  ]);
  const names = ['api', 'web', ...baseDependencies, 'milvus'];
  return {
    schemaVersion: 1,
    expectedRevision: revision,
    status: results.some(({ status }) => status === 'failed')
      ? 'failed'
      : 'passed',
    checks: Object.fromEntries(
      names.map((name, index) => [name, reportResult(results[index])]),
    ),
  };
}

async function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      revision: { type: 'string' },
      'api-base': { type: 'string' },
      web: { type: 'string' },
      'runtime-env': { type: 'string' },
      'timeout-ms': { type: 'string', default: '5000' },
    },
  });
  const revision = values.revision;
  const timeout = Number(values['timeout-ms']);
  if (
    !validRevision(revision) ||
    !values['runtime-env'] ||
    !Number.isSafeInteger(timeout) ||
    timeout < 100 ||
    timeout > 30000
  )
    throw new Error('Invalid verifier options');
  const api = targetUrl(values['api-base']);
  api.pathname = `${api.pathname.replace(/\/$/, '')}/health/release`;
  const web = targetUrl(values.web);
  const config = parseEnv(await readFile(values['runtime-env'], 'utf8'));
  if (
    !['milvus', 'elasticsearch'].includes(config.RAG_VECTOR_BACKEND ?? 'milvus')
  )
    throw new Error('Invalid vector mode');
  return { revision, timeout, api, web, config };
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(
      'Usage: node apps/api/scripts/verify-release.cjs --revision <git-sha> --api-base <url>/api/v1 --web <url> --runtime-env <file> [--timeout-ms 5000]',
    );
    return;
  }
  let report;
  try {
    report = await verify(await parseOptions(args));
  } catch {
    report = { schemaVersion: 1, status: 'invalid_configuration' };
    process.exitCode = 2;
  }
  if (report.status === 'failed') process.exitCode = 1;
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) void main(process.argv.slice(2));

module.exports = { dependency, parseOptions, verify };
