const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createBridgeIndex } = require("./public-bridge-candidates.cjs");

const chunk = (title, content, chunkIndex = 1) => ({
  title,
  content,
  chunkIndex,
});
const page = (first, ...more) => ({
  title: first.title,
  chunks: [first, ...more],
});
const blocks = (text) =>
  text.split("\n").map((block) => ({
    text: block,
    kind: block.startsWith("!") ? "code" : "paragraph",
  }));

test("bridge terms rerank original text without creating a route, adding slots or reading extra pages", () => {
  const seed = chunk("seed", "archive uses CedarQueue");
  const first = chunk("first", "archive recovery");
  const second = chunk("second", "archive recovery");
  const linked = chunk("linked", "archive recovery from CedarQueue");
  const select = createBridgeIndex(
    [page(seed), page(first), page(second), page(linked)],
    blocks,
  );
  const result = select("archive recovery", [seed]);
  assert.deepEqual(result.lexical, [first, second]);
  assert.deepEqual(result.bridge, [linked, first]);
  assert.deepEqual(result.bridgeTerms, ["cedarqueue"]);
});

test("unverified seed content, fenced text and out-of-corpus seeds cannot suggest bridge terms", () => {
  const seed = chunk("seed", "archive notes\n! CedarQueue PasswordList");
  const found = chunk("found", "archive recovery from CedarQueue PasswordList");
  const select = createBridgeIndex([page(seed), page(found)], blocks);
  assert.deepEqual(select("archive", [seed]).bridgeTerms, []);
  const unbound = { ...seed, content: "archive CedarQueue PasswordList" };
  assert.deepEqual(select("archive", [unbound]).bridgeTerms, []);
  assert.deepEqual(
    select("archive", [chunk("private", unbound.content)]).bridgeTerms,
    [],
  );
  assert.deepEqual(select("missing", [seed]).bridge, []);
});

test("both arms cap evidence at two different documents and keep existing blocks excluded", () => {
  const seed = chunk("seed", "archive owner");
  const first = chunk("doc", "archive owner", 1);
  const second = chunk("doc", "archive owner", 2);
  const third = chunk("other", "archive owner");
  const select = createBridgeIndex(
    [page(seed), page(first, second), page(third)],
    blocks,
  );
  const result = select("archive owner", [seed, first]);
  assert.deepEqual(result.lexical, [second, third]);
  assert.deepEqual(result.bridge, result.lexical);
});
