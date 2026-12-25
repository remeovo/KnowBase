const assert = require('node:assert/strict');

const endpointTextPolicy = 'two-endpoints-rrf-distinct-sources-v1';
const rankConstant = 60;

function endpointQueries({ question, request: { fromId, toId, kind } }) {
  const words = (value) => value.replace(/[.-]/gu, ' ');
  return [fromId, toId].map(
    (endpoint) => `${question} ${words(kind)} ${words(endpoint)}`,
  );
}

function sourceKey(item) {
  const reference = item?.sourceReference;
  assert.ok(
    typeof item?.documentId === 'string' &&
      item.documentId &&
      reference?.contentId &&
      reference.generation &&
      Number.isInteger(item.documentVersion) &&
      reference.version === item.documentVersion &&
      Number.isInteger(item.chunkIndex) &&
      reference.chunkIndex === item.chunkIndex,
    'Endpoint text returned an unbound source',
  );
  return JSON.stringify([
    item.documentId,
    reference.contentId,
    reference.version,
    reference.generation,
    reference.chunkIndex,
  ]);
}

function fuseEndpoints(rankings, topK) {
  const sources = new Map();
  for (const ranking of rankings) {
    assert.ok(
      Array.isArray(ranking) && ranking.length <= topK,
      'Invalid endpoint text ranking',
    );
    const seen = new Set();
    for (const [index, item] of ranking.entries()) {
      const key = sourceKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!sources.has(key)) sources.set(key, { item, score: 0 });
      sources.get(key).score += 1 / (rankConstant + index + 1);
    }
  }
  const ranked = [...sources.values()].sort(
    (left, right) => right.score - left.score,
  );
  const represented = new Set();
  const primary = [];
  const remainder = [];
  for (const { item } of ranked) {
    (represented.has(item.documentId) ? remainder : primary).push(item);
    represented.add(item.documentId);
  }
  return [...primary, ...remainder].slice(0, topK);
}

async function retrieveEndpointText(flow, topK, search, signal) {
  const rankings = [];
  for (const query of endpointQueries(flow)) {
    signal?.throwIfAborted();
    const result = await search(query);
    rankings.push(result.items);
  }
  signal?.throwIfAborted();
  return { items: fuseEndpoints(rankings, topK) };
}

module.exports = { endpointTextPolicy, retrieveEndpointText };
