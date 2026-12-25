const assert = require('node:assert/strict');
const { digest } = require('./public-independent-fixture.cjs');
const { normalizeText } = require('./evidence.cjs');

const upstreamPath =
  /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/blob\/([a-f0-9]{40})\/([\w./-]+)$/u;
const normalizeSource = (text) =>
  normalizeText(String(text).replaceAll('\\.', '.'));
const normalizeEvidenceSource = (text) =>
  normalizeSource(String(text).replace(/^[\t ]*Route-Support:[^\r\n]*/gmu, ''));
const annotate = (declaration, quote) =>
  `${declaration}\nRoute-Support: ${quote}`;

function withDeclaration(body, excerpt, declaration) {
  const blocks = body.split(/(\r?\n[\t ]*\r?\n)/u);
  const matches = blocks.flatMap((block, index) =>
    index % 2 === 0 && normalizeSource(block).includes(normalizeSource(excerpt))
      ? [index]
      : [],
  );
  assert.equal(
    matches.length,
    1,
    'Expected one original paragraph for the declared edge',
  );
  const [index] = matches;
  const original = new RegExp(
    excerpt
      .split('.')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
      .join(String.raw`(?:\\)?\.`),
    'u',
  );
  const quote = original.exec(normalizeText(blocks[index]))?.[0];
  assert.ok(quote, 'Unable to recover the literal source quote');
  blocks[index] += `\n\n${annotate(declaration, quote)}`;
  return blocks.join('');
}

async function loadFullSources(markup, request = fetch) {
  const documents = {};
  const upstreamSha256 = {};
  for (const [title, { source, excerpt, declaration }] of Object.entries(
    markup,
  )) {
    const match = upstreamPath.exec(source);
    assert.ok(
      match &&
        !match[3]
          .split('/')
          .some((part) => !part || part === '.' || part === '..'),
      title,
    );
    const [, repo, sha, file] = match;
    const response = await request(
      `https://raw.githubusercontent.com/${repo}/${sha}/${file}`,
      {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.equal(response.status, 200, `Missing pinned source: ${title}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 0 && bytes.length <= 64 * 1024, title);
    upstreamSha256[title] = digest(bytes);
    documents[title] = withDeclaration(
      bytes.toString('utf8'),
      excerpt,
      declaration,
    );
  }
  return { documents, upstreamSha256 };
}

module.exports = {
  loadFullSources,
  withDeclaration,
  annotate,
  normalizeSource,
  normalizeEvidenceSource,
};
