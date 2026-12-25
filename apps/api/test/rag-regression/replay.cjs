const assert = require('node:assert/strict');
const {
  RecallUnavailable,
} = require('../../dist/src/modules/rag/recall-unavailable.js');
const {
  DocumentAccessService,
} = require('../../dist/src/modules/authorization/document-access.service.js');
const {
  AnswerSourceAccessStore,
} = require('../../dist/src/modules/answer/answer-source-access.store.js');
const {
  AnswerSourceAccessService,
} = require('../../dist/src/modules/answer/answer-source-access.service.js');
const {
  runWithAnswerDeadline,
} = require('../../dist/src/modules/answer/answer-execution.js');
const {
  parseAnswerOutput,
} = require('../../dist/src/modules/answer/answer-output.js');
const {
  RagQueryService,
} = require('../../dist/src/modules/rag/rag-query.service.js');
const {
  HybridSearchService,
} = require('../../dist/src/modules/search/hybrid-search.service.js');
const {
  RerankService,
} = require('../../dist/src/modules/retrieval/rerank/rerank.service.js');
const {
  HybridRerankService,
} = require('../../dist/src/modules/retrieval/rerank/hybrid-rerank.service.js');

function snapshot({ documents, actor }) {
  const user = {
    id: actor.id ?? 'reader',
    role: 'MEMBER',
    active: true,
    team: actor.team,
  };
  const current = documents.map(
    ({ visibility, userIds, teams, ...document }) => ({
      title: '',
      category: null,
      team: null,
      tags: [],
      status: 'PUBLISHED',
      uploaderId: 'fixture-owner',
      ...document,
      contentId: `${document.id}-content-${document.version}`,
      permissions: { visibility, userIds, teams },
    }),
  );
  const access = new DocumentAccessService();
  const visible = () =>
    current.filter(
      (document) =>
        document.status === 'PUBLISHED' && access.canView(document, user),
    );
  const documentsQuery = {
    findVisiblePublishedIds: async () => visible().map(({ id }) => id),
    findPublishedByIds: async (ids) =>
      visible().filter(({ id }) => ids.includes(id)),
  };
  // Keep stale index hits and authorization changes visible to the real checks.
  const manager = {
    findOne: async () => user,
    find: async () => current,
    query: async () => [],
  };
  const store = new AnswerSourceAccessStore(
    {
      manager,
      transaction: async (work) => work(manager),
    },
    access,
  );
  return {
    user,
    documentsQuery,
    sourceAccess: new AnswerSourceAccessService(store),
    change({ documentId, visibility, version }) {
      const document = current.find(({ id }) => id === documentId);
      if (visibility) document.permissions = { visibility };
      if (version !== undefined) document.version = version;
    },
  };
}

function indexFixture(chunks, unavailableRoutes) {
  const route =
    (kind) =>
    async ({ topK }) => {
      if (unavailableRoutes.includes(kind))
        throw new Error('Fixture index unavailable');
      return chunks
        .filter((chunk) => chunk[kind] !== null)
        .map(
          ({
            id,
            documentId,
            version,
            content,
            chunkIndex = 0,
            [kind]: score,
          }) => ({
            id,
            documentId,
            version,
            content,
            score,
            chunkIndex,
            generation: `fixture-${id}`,
          }),
        )
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    };
  return {
    searchKeywordChunks: route('keyword'),
    searchChunks: route('semantic'),
  };
}

function modelOutput(replay, selected) {
  if (replay.mode === 'first-selected') {
    const [first] = selected;
    return first
      ? {
          status: 'answered',
          claims: [
            {
              text: first.content,
              evidence: [{ sourceId: 'S1', quote: first.content }],
            },
          ],
        }
      : { status: 'insufficient', claims: [] };
  }
  return {
    status: replay.status,
    claims: replay.claims.map(({ text, chunk, quote }) => ({
      text,
      evidence: [
        {
          sourceId: `S${selected.findIndex(({ chunkId }) => chunkId === chunk) + 1}`,
          quote,
        },
      ],
    })),
  };
}

async function replayCase(testCase) {
  const {
    question,
    topK,
    chunks,
    replay,
    beforePublish,
    unavailableRoutes = [],
  } = testCase;
  const { user, documentsQuery, sourceAccess, change } = snapshot(testCase);
  const rag = new RagQueryService(
    { embedQuery: async () => [1] },
    indexFixture(chunks, unavailableRoutes),
    documentsQuery,
  );
  const recalled = new Set();
  const ranker = new HybridRerankService(new RerankService(), {
    settings: { mode: 'rule' },
  });
  const search = new HybridSearchService(rag, {
    rerank(query, candidates, options) {
      for (const item of candidates) recalled.add(item.chunkId);
      return ranker.rerank(query, candidates, options);
    },
  });
  let selected;
  try {
    ({ items: selected } = await search.search(
      { query: question, topK },
      user,
    ));
  } catch (error) {
    if (!(error instanceof RecallUnavailable)) throw error;
    return {
      recalled: [...recalled],
      selected: [],
      result: 'retrieval-unavailable',
      claims: [],
    };
  }
  const output = {
    recalled: [...recalled],
    selected,
    result: 'invalid',
    claims: [],
    phase: 'before-generation',
  };
  return runWithAnswerDeadline(async (execution) => {
    try {
      const lease = await sourceAccess.watch(selected, user, execution);
      try {
        const parsed = parseAnswerOutput(
          JSON.stringify(modelOutput(replay, selected)),
          selected,
        );
        if (!parsed) return output;
        if (beforePublish) change(beforePublish);
        output.phase = 'publication';
        await lease.publish(() => {
          output.result = parsed.status;
          output.claims = parsed.claims.map(({ text, evidence }) => ({
            text,
            evidence: evidence.map(({ sourceId, quote }) => ({
              item: selected[Number(sourceId.slice(1)) - 1],
              quote,
            })),
          }));
        });
        return output;
      } finally {
        lease.close();
      }
    } catch (error) {
      assert.equal(
        error.code,
        'ANSWER_SOURCE_CHANGED',
        'Unexpected access/workflow failure',
      );
      output.result = 'blocked';
      return output;
    }
  });
}

module.exports = { replayCase };
