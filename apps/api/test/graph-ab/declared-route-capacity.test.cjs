const assert = require('node:assert/strict');
const { test } = require('node:test');
const { addCapacityGraph, capacity } = require('./declared-route-capacity.cjs');

const flow = {
  request: { fromId: 'ops.inbox', toId: 'ops.queue', kind: 'forwards-to' },
};

test('capacity staging refuses any environment outside the acceptance stack', async () => {
  await assert.rejects(
    addCapacityGraph({ project: 'knowbase' }, [flow]),
    /knowbase-acceptance/u,
  );
});

test('separates real lookup noise from hidden and stale candidate paths in the capacity index', async () => {
  let documents;
  const entries = [];
  const count = (total) => ({
    records: [{ get: () => ({ toNumber: () => total }) }],
  });
  const environment = {
    project: 'knowbase-acceptance-0123abcd',
    source: {
      transaction: (write) =>
        write({
          async query(_sql, [parameters]) {
            documents = JSON.parse(parameters);
          },
        }),
    },
    graph: {
      async executeQuery(_query, parameters) {
        if (parameters) entries.push(...parameters.entries);
        return count(
          (parameters?.entries ?? entries).reduce(
            (total, entry) =>
              total + entry.paths.length * capacity.edgesPerBranch,
            0,
          ),
        );
      },
    },
  };
  const recorded = await addCapacityGraph(environment, [flow]);
  assert.equal(recorded.documents, capacity.visibleDocuments + 2);
  assert.equal(
    recorded.syntheticEdges,
    capacity.visibleDocuments *
      capacity.branchesPerDocument *
      capacity.edgesPerBranch +
      6,
  );
  assert.equal(documents.length, recorded.documents);
  assert.equal(entries.length, recorded.documents);
  const [hidden, stale] = documents.slice(-2);
  assert.equal(hidden.team, 'other');
  assert.equal(stale.team, 'quality');
  assert.equal(entries.at(-2).generation, hidden.head);
  assert.notEqual(entries.at(-1).generation, stale.head);
  for (const { paths } of entries.slice(-2))
    assert.equal(paths[0].at(-1), flow.request.toId);
  assert.notEqual(entries[0].paths[0].at(-1), flow.request.toId);
});
