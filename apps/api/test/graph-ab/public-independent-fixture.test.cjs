const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { readFullPublicManifest } = require('./public-workflow-screen.cjs');
const {
  verifyIndependentFixture,
} = require('./public-independent-fixture.cjs');

const fixture = require('../../../../benchmarks/graph-public-independent-v1/corpus.json');
const rules = fs.readFileSync(
  path.join(__dirname, 'public-natural-candidates.cjs'),
);
const development = readFullPublicManifest(
  ...[1, 2, 3].map((version) =>
    fs.readFileSync(
      path.join(
        __dirname,
        `../../../../benchmarks/graph-public-workflows-v${version}/corpus.json`,
      ),
    ),
  ),
);

test('locks the development rules and checks path, content and question disjointness', () => {
  assert.doesNotThrow(() =>
    verifyIndependentFixture(fixture, development, rules),
  );
  assert.throws(
    () => verifyIndependentFixture(fixture, development, `${rules}\n`),
    /Frozen graph rules changed/u,
  );
  const [doc] = Object.values(development.documents);
  const changed = structuredClone(fixture);
  changed.documents['network-model'].path = doc.path;
  assert.throws(
    () => verifyIndependentFixture(changed, development, rules),
    /Source overlap/u,
  );
  changed.documents['network-model'] = {
    ...fixture.documents['network-model'],
    sha256: doc.sha256,
  };
  assert.throws(
    () => verifyIndependentFixture(changed, development, rules),
    /Source overlap/u,
  );
  changed.documents['network-model'] = fixture.documents['network-model'];
  changed.cases[0].question = development.cases[0].question;
  assert.throws(
    () => verifyIndependentFixture(changed, development, rules),
    /Question overlap/u,
  );
});
