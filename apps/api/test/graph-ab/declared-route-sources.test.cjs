const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  loadFullSources,
  withDeclaration,
} = require('./declared-route-sources.cjs');

const source =
  'https://github.com/owner/repo/blob/' + 'a'.repeat(40) + '/docs/manual.md';
const excerpt = 'Forward telemetry to the gateway.';
const declaration =
  'Route: [telemetry.agent|Agent] -forwards-to-> [telemetry.gateway|Gateway]';
const body =
  '# Manual\r\n\r\nForward telemetry to\r\nthe gateway\\.\r\n\r\nTail section.\r\n';

test('adds one standalone declaration without deleting or rewriting upstream content', async () => {
  const seen = [];
  const result = await loadFullSources(
    { Manual: { source, excerpt, declaration } },
    async (url, request) => {
      seen.push(url);
      assert.equal(request.redirect, 'error');
      assert.ok(request.signal instanceof AbortSignal);
      return new Response(body);
    },
  );
  assert.deepEqual(seen, [
    'https://raw.githubusercontent.com/owner/repo/' +
      'a'.repeat(40) +
      '/docs/manual.md',
  ]);
  const inserted = `\n\n${declaration}\nRoute-Support: ${excerpt.replace('.', '\\.')}`;
  assert.equal(result.documents.Manual.replace(inserted, ''), body);
  assert.ok(
    result.documents.Manual.includes(
      `the gateway\\.${inserted}\r\n\r\nTail section.`,
    ),
  );
  assert.match(result.upstreamSha256.Manual, /^[a-f0-9]{64}$/u);
});

test('rejects ambiguous, missing, unpinned and oversized sources', async () => {
  const prepare = (patch, request) =>
    loadFullSources(
      { Manual: { source, excerpt, declaration, ...patch } },
      request,
    );
  assert.throws(
    () => withDeclaration(`${body}\n${body}`, excerpt, declaration),
    /one original paragraph/u,
  );
  assert.throws(
    () => withDeclaration(body, 'Not here.', declaration),
    /one original paragraph/u,
  );
  for (const invalid of [
    source.replace('a'.repeat(40), 'main'),
    source.replace('/docs/', '/docs/../'),
    source.replace('github.com', 'example.com'),
  ]) {
    await assert.rejects(
      prepare({ source: invalid }, () =>
        assert.fail('unexpected network request'),
      ),
    );
  }
  await assert.rejects(
    prepare({}, async () => new Response(null, { status: 404 })),
    /Missing pinned source/u,
  );
  await assert.rejects(
    prepare({}, async () => new Response('x'.repeat(64 * 1024 + 1))),
  );
});
