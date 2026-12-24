const assert = require('node:assert/strict');
const {
  normalizeEvidenceSource,
  normalizeSource,
} = require('./declared-route-sources.cjs');

async function measureDiscovery(flow, { actors, titles, markup, signal }) {
  signal?.throwIfAborted();
  const parameters = new URLSearchParams({
    query: flow.graphQuery,
    maxHops: flow.documents.length,
    limit: 12,
  });
  const search = async (actor) => {
    signal?.throwIfAborted();
    const { items } = await actor('GET', `/graph/search?${parameters}`);
    assert.ok(Array.isArray(items), 'Invalid graph search response');
    return items;
  };
  const started = performance.now();
  const paths = await search(actors.reader);
  const ms = Math.round(performance.now() - started);
  const hidden = await search(actors.outsider);
  const relationType = flow.request.kind === 'forwards-to' ? '转发' : '归档';
  const match = paths.find(
    ({ relations }) =>
      relations.length === flow.documents.length &&
      relations.every(
        ({ type, documentId, documentVersion, source }, index) => {
          const title = flow.documents[index];
          const reference = source?.reference;
          return (
            type === relationType &&
            titles[documentId] === title &&
            normalizeSource(source?.quote) ===
              normalizeSource(markup[title].excerpt) &&
            reference?.contentId &&
            reference.generation &&
            reference.version === documentVersion &&
            Number.isInteger(reference.chunkIndex) &&
            reference.chunkIndex >= 0
          );
        },
      ),
  );
  const verified = [];
  for (const { documentId, source } of match?.relations ?? []) {
    signal?.throwIfAborted();
    const reference = new URLSearchParams(source.reference);
    const link = `/documents/${documentId}/source?${reference}`;
    const { excerpt } = await actors.reader('GET', link);
    verified.push(
      normalizeEvidenceSource(excerpt).includes(normalizeSource(source.quote)),
    );
  }
  signal?.throwIfAborted();
  return {
    complete:
      verified.length === flow.documents.length && verified.every(Boolean),
    hiddenPaths: hidden.length,
    ms,
  };
}

module.exports = { measureDiscovery };
