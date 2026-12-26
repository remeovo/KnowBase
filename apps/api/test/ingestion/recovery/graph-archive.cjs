const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const neo4j = require('neo4j-driver');
const { sha } = require('./archive.cjs');

const file = 'neo4j.dump';
const staging = '/data/neo4j-recovery';

function admin(env, ...args) {
  return env.compose(
    'run',
    '--rm',
    '--no-deps',
    '-T',
    'neo4j',
    'neo4j-admin',
    'database',
    ...args,
  );
}

async function backupGraph(env, directory) {
  await env.compose('exec', '-T', 'neo4j', 'mkdir', '-p', staging);
  await env.compose('stop', 'neo4j');
  await admin(env, 'dump', 'neo4j', '--to-path=' + staging);
  const local = join(directory, file);
  await env.compose('cp', `neo4j:${staging}/${file}`, local);
  return { file, sha256: sha(await readFile(local)) };
}

async function verifyGraph(directory, entry) {
  assert.equal(entry?.file, file);
  assert.match(entry.sha256, /^[a-f0-9]{64}$/);
  const local = join(directory, file);
  assert.equal(
    sha(await readFile(local)),
    entry.sha256,
    'Neo4j backup checksum mismatch',
  );
  return local;
}

async function restoreGraph(env, local) {
  await env.compose('exec', '-T', 'neo4j', 'mkdir', '-p', staging);
  await env.compose('cp', local, `neo4j:${staging}/${file}`);
  await env.compose('stop', 'neo4j');
  await admin(
    env,
    'load',
    'neo4j',
    '--from-path=' + staging,
    '--overwrite-destination=true',
  );
  await env.compose('start', '--wait', '--wait-timeout', '90', 'neo4j');
  const port = (await env.compose('port', 'neo4j', '7687')).split(':').at(-1);
  const settings = env.applicationOptions.env;
  settings.NEO4J_URI = `bolt://127.0.0.1:${port}`;
  await env.graph.close();
  env.graph = neo4j.driver(
    settings.NEO4J_URI,
    neo4j.auth.basic(settings.NEO4J_USER, settings.NEO4J_PASSWORD),
  );
  await env.graph.verifyConnectivity();
}

module.exports = { backupGraph, verifyGraph, restoreGraph };
