const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  prepareBalancedEndpointProbe,
} = require('./balanced-endpoint-probe.cjs');

const source = (chunkId, content = '', documentId = chunkId) => ({
  chunkId,
  documentId,
  content,
  title: '',
  sourceReference: {},
  sources: ['keyword'],
});
const user = { id: 'reader' };
const context = {
  supplement: (_question, base, items) => ({
    items: [...base.items, ...items],
  }),
};
const primary = [source('one'), source('two'), source('three')];
const summary = { chunkId: 'graph', sources: ['graph'] };
const neighbor = {
  ...source('neighbor'),
  contextOrigin: { kind: 'parent-neighbor' },
};
const baseline = { items: [...primary, summary, neighbor] };

test('uses only explicit endpoints, protects the leading primary chunks and graph summary, and does not widen the window', async () => {
  const calls = [];
  const novel = source('new-left', 'Left is current');
  const right = source('new-right', 'Right is current');
  const hybrid = {
    search: async (request, reader) => {
      calls.push([request, reader]);
      return {
        items:
          request.query === 'left'
            ? [
                source('invalid', 'NotLeft'),
                source('same-doc', 'Left', 'one'),
                novel,
              ]
            : [{ ...right, sourceReference: undefined }, right],
      };
    },
  };
  const validated = [];
  const probe = prepareBalancedEndpointProbe(
    context,
    hybrid,
    async (...args) => validated.push(args),
    (question) => (question === 'route?' ? ['left', 'right'] : null),
  );
  assert.deepEqual(await probe('ordinary?', baseline, user), {
    candidate: baseline,
    requests: 0,
  });
  assert.deepEqual(await probe('route?', baseline, user), {
    candidate: { items: [primary[0], primary[1], summary, novel, right] },
    requests: 2,
  });
  assert.deepEqual(calls, [
    [{ query: 'left', topK: 5 }, user],
    [{ query: 'right', topK: 5 }, user],
  ]);
  assert.deepEqual(validated, [
    [novel, user],
    [right, user],
  ]);
  assert.equal(baseline.items.length, 5);
});

test('keeps the original window when validation fails or the replacement exceeds its prompt budget', async () => {
  const hybrid = {
    search: async ({ query }) => ({ items: [source(query, query)] }),
  };
  const endpoints = () => ['left', 'right'];
  const probe = prepareBalancedEndpointProbe(
    context,
    hybrid,
    async ({ chunkId }) => {
      if (chunkId === 'right') throw new Error('stale');
    },
    endpoints,
  );
  assert.deepEqual(await probe('route?', baseline, user), {
    candidate: baseline,
    requests: 2,
    failure: true,
  });
  const limited = { supplement: (_question, base) => base };
  assert.deepEqual(
    await prepareBalancedEndpointProbe(
      limited,
      hybrid,
      async () => {},
      endpoints,
    )('route?', baseline, user),
    {
      candidate: baseline,
      requests: 2,
    },
  );
});
