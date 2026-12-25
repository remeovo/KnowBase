const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { parseEnv } = require('node:util');
const { createLocalSettings, renderApiEnv } = require('./init-local-env.cjs');

function services(profile, settings) {
  const args = ['compose', '-f', 'deploy/docker-compose.yml'];
  if (profile) args.push('--profile', profile);
  args.push('config', '--format', 'json');
  return JSON.parse(
    execFileSync('docker', args, {
      env: { ...process.env, COMPOSE_PROFILES: '', ...settings },
    }),
  ).services;
}

test('generated API configuration enables graph lookup without enabling answer evidence', () => {
  const { api } = createLocalSettings();
  const env = parseEnv(renderApiEnv(api));
  assert.equal(env.RAG_DIRECTED_ROUTE_EVIDENCE, 'false');
  assert.equal(env.GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED, 'true');
});

test('Compose uses isolated ports and matching generated credentials', () => {
  const { compose, api } = createLocalSettings();
  assert.equal(
    new Set(Object.values(compose)).size,
    Object.keys(compose).length,
  );
  assert.notEqual(
    compose.KB_POSTGRES_PASSWORD,
    createLocalSettings().compose.KB_POSTGRES_PASSWORD,
  );
  assert.equal(services(null, compose)['langfuse-web'], undefined);
  const configured = services('langfuse', compose);
  for (const service of Object.values(configured)) {
    for (const port of service.ports ?? [])
      assert.equal(port.host_ip, '127.0.0.1');
  }
  assert.equal(
    configured.postgres.environment.POSTGRES_PASSWORD,
    api.POSTGRES_PASSWORD,
  );
  assert.equal(
    configured.elasticsearch.environment['xpack.security.enabled'],
    'true',
  );
  assert.equal(
    configured.elasticsearch.environment.ELASTIC_PASSWORD,
    api.ELASTICSEARCH_PASSWORD,
  );
  assert.equal(
    configured['langfuse-web'].environment.LANGFUSE_INIT_PROJECT_SECRET_KEY,
    api.LANGFUSE_SECRET_KEY,
  );
});
