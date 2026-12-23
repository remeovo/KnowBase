const assert = require("node:assert/strict");

async function readAnswer({ actors, env }, question, document, topK = 5) {
  const answer = await actors.reader(
    "POST",
    "/rag/answer",
    { question, topK },
    201,
  );
  assert.equal(answer.status, "answered");
  const trace = await env.trace(question);
  const citation = answer.citations.find(
    (item) => item.documentId === document.id,
  );
  assert.equal(citation?.sourceReference?.version, document.version);
  const sourceUrl = `/documents/${document.id}/source?${new URLSearchParams(citation.sourceReference)}`;
  const source = await actors.reader("GET", sourceUrl);
  const recallRoutes = ["keyword", "semantic"].map((route) => ({
    route,
    candidates: trace.recalls
      .filter((round) => round.route === route)
      .flatMap((round) => round.items.map((item) => item.content)),
  }));
  return {
    trace,
    source,
    sourceUrl,
    evidence: {
      sourceVersion: citation.sourceReference.version,
      sourceExcerpt: source.excerpt,
      recallRoutes,
      context: answer.contexts.map((item) => item.content).filter(Boolean),
      answer: answer.answer,
    },
  };
}

function reachedRecall(trace, document, quote) {
  return trace.recalls.some((recall) =>
    recall.items.some(
      (item) => item.documentId === document.id && item.content.includes(quote),
    ),
  );
}

function reachedGeneration(trace, document, quote) {
  return trace.models.some((record) =>
    record.items.some(
      (item) => item.documentId === document.id && item.content.includes(quote),
    ),
  );
}

module.exports = { readAnswer, reachedRecall, reachedGeneration };
