const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function verifyIndependentFixture(fixture, development, rules) {
  assert.equal(fixture.schema, 'graph-public-independent-v1');
  assert.equal(fixture.ruleSha256, digest(rules), 'Frozen graph rules changed');
  const priorPaths = new Set(
    Object.values(development.documents).map(({ path }) => path),
  );
  const priorDigests = new Set(
    Object.values(development.documents).map(({ sha256 }) => sha256),
  );
  const priorQuestions = new Set(
    development.cases.map(({ question }) => question),
  );
  const paths = new Set();
  for (const { path, sha256 } of Object.values(fixture.documents)) {
    assert.ok(
      !priorPaths.has(path) && !priorDigests.has(sha256) && !paths.has(path),
      `Source overlap: ${path}`,
    );
    paths.add(path);
  }
  for (const { id, question } of fixture.cases)
    assert.ok(!priorQuestions.has(question), `Question overlap: ${id}`);
}

module.exports = { digest, verifyIndependentFixture };
