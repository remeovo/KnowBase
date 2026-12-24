const assert = require('node:assert/strict');
const path = require('node:path');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const fixture = require('../../../../benchmarks/graph-natural-source-v1/corpus.json');
const { loadFrozenDocuments } = require('./holdout.cjs');

async function run() {
  const { naturalRouteFacts } = load('pipeline/kg/natural-route-facts.js');
  const documents = await loadFrozenDocuments(
    fixture,
    path.resolve(__dirname, '../../../..'),
  );
  const observed = Object.fromEntries(
    Object.entries(documents).map(([id, text]) => [
      id,
      naturalRouteFacts(text),
    ]),
  );
  assert.deepEqual(observed, fixture.expected);
  console.log(
    JSON.stringify(
      { checked: Object.keys(observed).length, observed },
      null,
      2,
    ),
  );
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
