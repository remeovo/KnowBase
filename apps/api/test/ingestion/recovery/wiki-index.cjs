const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { sha } = require('./archive.cjs');

function indexes(full) {
  return full
    ? ['acceptance_chunks', 'acceptance_documents']
    : ['acceptance_chunks'];
}
const repository = 'wiki_recovery';
const snapshotName = 'checkpoint';
const storage = '/usr/share/elasticsearch/data/wiki-recovery';
const file = 'wiki-index.tar.gz';
const staging = '/tmp/' + file;

async function register(env, readonly = false) {
  await env.elastic.snapshot.createRepository({
    name: repository,
    body: { type: 'fs', settings: { location: storage, readonly } },
  });
}

async function backupWikiIndex(env, directory, full = false) {
  const expected = indexes(full);
  await env.elastic.indices.refresh({ index: expected });
  await register(env);
  const result = await env.elastic.snapshot.create({
    repository,
    snapshot: snapshotName,
    indices: expected.join(','),
    include_global_state: false,
    wait_for_completion: true,
  });
  assert.equal(result.snapshot.state, 'SUCCESS');
  assert.deepEqual([...result.snapshot.indices].sort(), expected);
  await env.compose(
    'exec',
    '-T',
    'elasticsearch',
    'tar',
    '-czf',
    staging,
    '-C',
    storage,
    '.',
  );
  const local = path.join(directory, file);
  await env.compose('cp', `elasticsearch:${staging}`, local);
  return { file, indexes: expected, sha256: sha(await readFile(local)) };
}

async function verifyWikiIndex(directory, entry, full = false) {
  assert.equal(entry?.file, file);
  assert.deepEqual(entry.indexes ?? [entry.index], indexes(full));
  assert.match(entry.sha256, /^[a-f0-9]{64}$/u);
  const local = path.join(directory, file);
  assert.equal(
    sha(await readFile(local)),
    entry.sha256,
    'Wiki index backup checksum mismatch',
  );
  return local;
}

async function restoreWikiIndex(env, local, full = false) {
  const expected = indexes(full);
  for (const index of expected)
    assert.equal(await env.elastic.indices.exists({ index }), false);
  await env.compose('cp', local, `elasticsearch:${staging}`);
  await env.compose('exec', '-T', 'elasticsearch', 'mkdir', '-p', storage);
  await env.compose(
    'exec',
    '-T',
    'elasticsearch',
    'tar',
    '-xzf',
    staging,
    '-C',
    storage,
    '.',
  );
  await register(env, true);
  const result = await env.elastic.snapshot.restore({
    repository,
    snapshot: snapshotName,
    indices: expected.join(','),
    include_global_state: false,
    include_aliases: false,
    wait_for_completion: true,
  });
  assert.deepEqual([...result.snapshot.indices].sort(), expected);
  assert.ok(result.snapshot.shards.successful > 0);
  assert.equal(result.snapshot.shards.failed, 0);
}

module.exports = { backupWikiIndex, verifyWikiIndex, restoreWikiIndex };
