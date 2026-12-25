const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { sampleType, flows, documents } = require('./corpus.json');

async function prepare() {
  assert.equal(sampleType, 'synthetic');
  const root = await fs.mkdtemp(path.join(tmpdir(), 'knowbase-m8-simulation-'));
  const manifest = {
    schema: 'graph-declared-route-business-v1',
    sampleType,
    approvedForLocalEvaluation: true,
    topK: 3,
    flows,
    documents: {},
  };
  try {
    for (const [id, { markdown, ...review }] of Object.entries(documents)) {
      assert.match(id, /^[a-z][a-z0-9-]+$/u);
      const file = `${id}.md`;
      await fs.writeFile(path.join(root, file), markdown, { mode: 0o600 });
      manifest.documents[id] = {
        file,
        sha256: createHash('sha256').update(markdown).digest('hex'),
        ...review,
      };
    }
    const filename = path.join(root, 'manifest.json');
    await fs.writeFile(filename, JSON.stringify(manifest, null, 2) + '\n', {
      mode: 0o600,
    });
    return filename;
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true });
    throw error;
  }
}

prepare()
  .then(console.log)
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
