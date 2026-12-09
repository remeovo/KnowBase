const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtemp, mkdir, writeFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { digest } = require("../quality/corpus.cjs");
const { validateCases, verify } = require("./corpus.cjs");
const definition = require("../../../../../benchmarks/ingestion-formats-v1/cases.json");

test("all formats include development and independent holdout checks", () => {
  const cases = validateCases(definition);
  assert.equal(cases.filter((sample) => sample.split === "holdout").length, 7);
  assert.equal(cases.flatMap((sample) => sample.checks).length, 56);
  assert.equal(
    cases
      .flatMap((sample) => sample.checks)
      .filter((check) => check.kind === "refusal").length,
    2,
  );
});

test("rejects duplicate identifiers, escaping files and related documents split across sets", () => {
  for (const mutate of [
    (suite) => {
      suite.cases[1].id = suite.cases[0].id;
    },
    (suite) => {
      suite.cases[0].file = "../case.pdf";
    },
    (suite) => {
      suite.cases[3].family = suite.cases[0].family;
    },
  ]) {
    const suite = structuredClone(definition);
    mutate(suite);
    assert.throws(() => validateCases(suite));
  }
});

test("verifies original and annotation digests and detects incomplete or changed output", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "knowbase-format-baseline-"));
  try {
    await assert.rejects(verify(root), { code: "ENOENT" });
    const originals = path.join(root, "originals");
    await mkdir(originals);
    const annotation = JSON.stringify(definition);
    await writeFile(path.join(root, "cases.json"), annotation);
    const entries = [];
    for (const { id, file } of definition.cases) {
      const bytes = Buffer.from(id);
      await writeFile(path.join(originals, file), bytes);
      entries.push({
        id,
        file,
        sha256: digest(bytes),
        bytes: bytes.length,
      });
    }
    await writeFile(
      path.join(root, "manifest.json"),
      JSON.stringify({
        schema: "cross-format-inputs-v1",
        annotationSha256: digest(annotation),
        originals: entries,
      }),
    );
    assert.equal((await verify(root)).originals, 28);
    await writeFile(path.join(originals, entries[0].file), "changed");
    await assert.rejects(verify(root), /Changed original/);
    await writeFile(path.join(root, "cases.json"), annotation + "\n");
    await assert.rejects(verify(root), /Annotations changed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
