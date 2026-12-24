const assert = require('node:assert/strict');
const { test } = require('node:test');
const { retrieveEndpointText } = require('./declared-route-endpoint-text.cjs');
const { measure } = require('./declared-route-pilot-run.cjs');

const flow = {
  question: 'Where do the notifications go?',
  request: {
    fromId: 'ops.inbox',
    toId: 'ops.long-term-vault',
    kind: 'archives-to',
  },
  textQualifier: 'not provided to this control',
  documents: ['hidden gold mapping'],
};

function source(documentId, chunkIndex = 0, generation = 'active') {
  return {
    documentId,
    documentVersion: 1,
    chunkIndex,
    sourceReference: {
      contentId: `content-${documentId}`,
      generation,
      version: 1,
      chunkIndex,
    },
  };
}

test('queries only the original question, endpoint IDs and relation, then shares the original result budget', async () => {
  const inbox = source('inbox');
  const otherInboxChunk = source('inbox', 1);
  const relay = source('relay');
  const vault = source('vault');
  const queries = [];
  const { items } = await retrieveEndpointText(flow, 3, async (query) => {
    queries.push(query);
    return {
      items:
        queries.length === 1
          ? [inbox, otherInboxChunk, relay]
          : [vault, inbox, otherInboxChunk],
    };
  });
  assert.deepEqual(queries, [
    `${flow.question} archives to ops inbox`,
    `${flow.question} archives to ops long term vault`,
  ]);
  assert.deepEqual(items, [inbox, vault, relay]);
});

test('ignores repeated chunk votes within a list and never coalesces distinct source revisions', async () => {
  const original = source('inbox');
  const revised = source('inbox', 0, 'new');
  const vault = source('vault');
  const rankings = [
    [original, original, revised],
    [vault, revised],
  ];
  const { items } = await retrieveEndpointText(flow, 3, async () => ({
    items: rankings.shift(),
  }));
  assert.deepEqual(items, [revised, vault, original]);
});

test('an empty valid result is distinct from a missing, oversized or unbound result', async () => {
  assert.deepEqual(
    await retrieveEndpointText(flow, 3, async () => ({ items: [] })),
    { items: [] },
  );
  for (const items of [undefined, [source('one'), source('two')]])
    await assert.rejects(
      retrieveEndpointText(flow, 1, async () => ({ items })),
      /Invalid endpoint text ranking/u,
    );
  await assert.rejects(
    retrieveEndpointText(flow, 3, async () => ({
      items: [source('one'), { documentId: 'unbound' }],
    })),
    /unbound source/u,
  );
  await assert.rejects(
    retrieveEndpointText(flow, 3, async () => {
      throw Error('failed HTTP request');
    }),
    /failed HTTP request/u,
  );
});

test('a cancelled first endpoint never issues the second query', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    retrieveEndpointText(
      flow,
      3,
      async () => {
        calls++;
        controller.abort();
        return { items: [] };
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});

test('the original snapshot records separate same-budget endpoint coverage even without graph lookup', async () => {
  const evidence = [
    { ...source('inbox'), content: 'Inbox stores the initial notifications.' },
    {
      ...source('vault'),
      content: 'Vault retains the archived notifications.',
    },
  ];
  const controls = [];
  const context = {
    actors: {
      reader: async (method, route, request, expected) => {
        assert.deepEqual(
          [method, route, request.topK, expected],
          ['POST', '/search/hybrid', 3, 201],
        );
        controls.push(request.query);
        return {
          items: [
            evidence[Number(request.query.endsWith('ops long term vault'))],
          ],
        };
      },
    },
    data: {
      topK: 3,
      markup: Object.fromEntries(
        evidence.map(({ documentId, content }) => [
          documentId,
          { excerpt: content },
        ]),
      ),
    },
    env: {
      probe: async () => ({
        baseline: { items: evidence.slice(0, 1) },
        baselineMs: 1,
      }),
    },
    titles: { inbox: 'inbox', vault: 'vault' },
    endpointText: true,
  };
  const result = await measure(
    { ...flow, documents: ['inbox', 'vault'] },
    context,
    1,
    false,
  );
  assert.deepEqual(controls, [
    `${flow.question} archives to ops inbox`,
    `${flow.question} archives to ops long term vault`,
    `${flow.question} ${flow.textQualifier}`,
    flow.question,
  ]);
  assert.deepEqual(result.baseline, [true, false]);
  assert.deepEqual(result.endpointText, [true, true]);
  assert.ok(Number.isFinite(result.queryMs.endpointText));
  assert.equal(result.graph, undefined);
});
