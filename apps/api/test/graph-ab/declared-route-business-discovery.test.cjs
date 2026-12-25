const assert = require('node:assert/strict');
const { test } = require('node:test');
const { measureDiscovery } = require('./declared-route-business-discovery.cjs');

const flow = {
  graphQuery: 'Inbox',
  documents: ['intake', 'relay'],
  request: { kind: 'forwards-to' },
};

function fixture() {
  const titles = { first: 'intake', second: 'relay' };
  const markup = {
    intake: { excerpt: 'Inbox forwards work to Relay.' },
    relay: { excerpt: 'Relay forwards work to Vault.' },
  };
  const relations = Object.entries(titles).map(([documentId, title]) => ({
    type: '转发',
    documentId,
    documentVersion: 2,
    source: {
      quote: markup[title].excerpt,
      reference: {
        contentId: 'body',
        generation: 'current',
        version: 2,
        chunkIndex: 1,
      },
    },
  }));
  const route = '/graph/search?query=Inbox&maxHops=2&limit=12';
  const links = [];
  const state = { hidden: [], annotationOnly: false };
  const actors = {
    async reader(method, url) {
      assert.equal(method, 'GET');
      if (url === route) return { items: [{ relations }] };
      links.push(url);
      const relation = relations.find(({ documentId }) =>
        url.startsWith(`/documents/${documentId}/source?`),
      );
      const quote = relation.source.quote;
      return {
        excerpt: state.annotationOnly ? `Route-Support: ${quote}` : quote,
      };
    },
    async outsider(method, url) {
      assert.equal(method, 'GET');
      assert.equal(url, route);
      return { items: state.hidden };
    },
  };
  return { actors, titles, markup, state, relations, links };
}

test('verifies the ordered path in the graph search response and reads its inline sources', async () => {
  const context = fixture();
  const result = await measureDiscovery(flow, context);
  assert.equal(result.complete, true);
  assert.equal(result.hiddenPaths, 0);
  assert.ok(result.ms >= 0);
  assert.deepEqual(
    context.links,
    ['first', 'second'].map(
      (id) =>
        `/documents/${id}/source?contentId=body&generation=current&version=2&chunkIndex=1`,
    ),
  );
});

test('rejects reversed hops, stale references and annotation-only sources', async () => {
  const reversed = fixture();
  reversed.relations.reverse();
  assert.equal((await measureDiscovery(flow, reversed)).complete, false);
  assert.deepEqual(reversed.links, []);

  const stale = fixture();
  stale.relations[0].source.reference.version = 1;
  assert.equal((await measureDiscovery(flow, stale)).complete, false);

  const annotation = fixture();
  annotation.state.annotationOnly = true;
  assert.equal((await measureDiscovery(flow, annotation)).complete, false);
});

test('reports paths exposed to another team and stops before requests when aborted', async () => {
  const context = fixture();
  context.state.hidden = [{ relations: context.relations }];
  assert.equal((await measureDiscovery(flow, context)).hiddenPaths, 1);
  const signal = AbortSignal.abort('test stop');
  await assert.rejects(
    measureDiscovery(flow, { signal }),
    (reason) => reason === 'test stop',
  );
});
