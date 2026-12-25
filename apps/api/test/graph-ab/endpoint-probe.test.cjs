const assert = require('node:assert/strict');
const { test } = require('node:test');
const { prepareEndpointProbe } = require('./endpoint-probe.cjs');

test('keeps primary evidence and replaces only one neighbor with a validated endpoint source', async () => {
  const sources = Array.from({ length: 10 }, (_, index) => ({
    chunkId: String(index),
  }));
  sources[8].contextOrigin = { kind: 'parent-neighbor' };
  const source = {
    chunkId: 'new',
    content: 'LiteLLM handles chat',
    sourceReference: { version: 1 },
  };
  const user = { id: 'reader' };
  const seen = [];
  const context = {
    supplement: (_question, base, items) => ({
      items: [...base.items, ...items],
    }),
  };
  const hybrid = {
    search: async (query, reader) => {
      seen.push([query, reader]);
      return {
        items: [{ ...source, content: 'NotLiteLLM handles chat' }, source],
      };
    },
  };
  const validate = async (item, reader) => seen.push([item, reader]);
  const probe = prepareEndpointProbe(context, hybrid, validate, (question) =>
    question === 'route?' ? ['litellm', 'other'] : null,
  );
  const baseline = { items: sources };
  assert.equal(await probe('ordinary?', baseline, user), baseline);
  assert.deepEqual(seen, []);
  const compared = await probe('route?', baseline, user);
  assert.deepEqual(seen, [
    [{ query: 'litellm', topK: 3 }, user],
    [source, user],
  ]);
  assert.deepEqual(compared.items, [
    ...sources.filter((_, index) => index !== 8),
    source,
  ]);
  assert.equal(baseline.items.length, 10);
});

test('preserves the baseline when the supplement does not fit and never admits unvalidated evidence', async () => {
  const source = {
    chunkId: 'new',
    content: 'anchor description',
    sourceReference: {},
  };
  const baseline = { items: [] };
  const context = { supplement: (_question, original) => original };
  const hybrid = { search: async () => ({ items: [source] }) };
  const endpoints = () => ['anchor', 'other'];
  assert.equal(
    await prepareEndpointProbe(
      context,
      hybrid,
      async () => {},
      endpoints,
    )('route', baseline, {}),
    baseline,
  );
  await assert.rejects(
    prepareEndpointProbe(
      context,
      hybrid,
      async () => {
        throw Error('source changed');
      },
      endpoints,
    )('route', baseline, {}),
    /source changed/u,
  );
});
