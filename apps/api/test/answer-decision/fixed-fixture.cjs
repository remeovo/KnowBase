const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const {
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
async function open(file) {
  const corpus = JSON.parse(await fs.readFile(file));
  const docs = corpus.documents.map((d) => ({
    ...d,
    id: randomUUID(),
    key: d.id,
    version: 1,
  }));
  let selected = [];
  const retrieve = async () => ({
    items: selected.map((d) => ({
      documentId: d.id,
      documentVersion: 1,
      chunkId: d.id + ':v1:c0',
      chunkIndex: 0,
      title: d.title,
      content: d.text,
      sources: ['semantic'],
      score: 1,
      rerankScore: 1,
      semanticScore: 1,
      keywordScore: null,
      tags: [],
      team: null,
      category: null,
    })),
    graphUsed: false,
  });
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const parent = new (load(
    'answer/answer-parent-context.service.js',
  ).AnswerParentContextService)(
    new (load('answer/answer-context.service.js').AnswerContextService)(
      prompts,
    ),
    { neighbors: async () => [], validate: async () => {} },
  );
  return {
    docs,
    prompts,
    parent,
    retrieval: { retrieve },
    user: { id: randomUUID(), role: 'MEMBER', team: 'test' },
    select: (q) => {
      selected = docs.filter((d) => q.pool.includes(d.key));
    },
    cleanup: async () => {},
  };
}
module.exports = { open };
