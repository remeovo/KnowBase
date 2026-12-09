const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { fixtures } = require("../fixtures.cjs");
const { extendedFixtures } = require("../extended-fixtures.cjs");
const { digest } = require("../quality/corpus.cjs");
const { workbook } = require("../quality/generate.cjs");

const exec = promisify(execFile);
const benchmark = path.resolve(__dirname, "../../../../../benchmarks");
const definition = path.join(benchmark, "ingestion-formats-v1/cases.json");
const groups = {
  pdf: [".pdf"],
  word: [".docx", ".doc"],
  excel: [".xlsx", ".xls"],
  ppt: [".pptx", ".ppt"],
  image: [".png"],
  html: [".html", ".websnapshot"],
  text: [".md", ".txt"],
};

function validateCases(suite) {
  assert.equal(suite.schema, "cross-format-baseline-v1");
  assert.equal(suite.cases.length, 28);
  assert.equal(new Set(suite.cases.map((c) => c.id)).size, 28);
  assert.equal(new Set(suite.cases.map((c) => c.file)).size, 28);
  const familySplits = new Map();
  for (const sample of suite.cases) {
    assert.match(sample.id, /^[a-z][a-z0-9-]+$/);
    assert.match(sample.file, /^[a-z][a-z0-9-]+\.[a-z0-9]+$/);
    assert.match(sample.family, /^[a-z][a-z0-9-]+$/);
    assert.ok(groups[sample.format]?.includes(path.extname(sample.file)));
    assert.ok(["development", "holdout"].includes(sample.split));
    assert.ok(
      ["authored", "business", "complex", "core", "legacy"].includes(
        sample.source,
      ),
    );
    if (familySplits.has(sample.family))
      assert.equal(
        familySplits.get(sample.family),
        sample.split,
        "Related originals must stay in one split",
      );
    familySplits.set(sample.family, sample.split);
    assert.ok(sample.anchor.trim());
    assert.equal(sample.checks.length, 2);
    assert.equal(sample.checks[0].kind, "fact");
    assert.ok(["structure", "refusal"].includes(sample.checks[1].kind));
    for (const check of sample.checks) {
      assert.ok(check.question.trim());
      assert.ok(check.expected.trim());
    }
  }
  for (const [group, extensions] of Object.entries(groups)) {
    const cases = suite.cases.filter((sample) => sample.format === group);
    assert.equal(
      cases.filter((sample) => sample.split === "development").length,
      3,
      group,
    );
    assert.equal(
      cases.filter((sample) => sample.split === "holdout").length,
      1,
      group,
    );
    assert.deepEqual(
      new Set(cases.map((sample) => path.extname(sample.file))),
      new Set(extensions),
    );
  }
  return suite.cases;
}

async function sources(output, python, font) {
  const authored = path.join(output, "authored");
  const complex = path.join(output, "complex");
  await exec(python, [path.join(__dirname, "fixtures.py"), authored, font], {
    timeout: 60000,
  });
  await exec(
    python,
    [
      path.join(__dirname, "../complex-quality/generate.py"),
      complex,
      "--font",
      font,
    ],
    { timeout: 60000 },
  );
  const core = new Map(
    (await fixtures()).map((item) => [item.name, item.data]),
  );
  const converted = await extendedFixtures();
  const legacy = new Map(
    converted.fixtures.map((item) => [item.name, item.data]),
  );
  const snapshotHtml =
    '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>退货条件</title></head><body><nav><a href="#terms">退货条件</a></nav><main><h1 id="terms">退货条件</h1><p>商品签收后 7 天内可以提交申请。</p></main></body></html>';
  const local = {
    "returns.websnapshot": JSON.stringify({
      schema: "web-snapshot-v1",
      requestedUrl: "https://example.org/returns",
      finalUrl: "https://example.org/returns",
      capturedAt: "2026-11-18T08:30:00Z",
      html: snapshotHtml,
      sha256: digest(snapshotHtml),
    }),
    "renewal.html":
      '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>合成续期说明</title></head><body><nav><a href="#renewal">续期申请</a></nav><main><h1 id="renewal">续期申请</h1><p>请提前 12 天提交续期申请。</p></main></body></html>',
    "turnover.txt":
      "日班交接\r\n\r\n日班须在 18:10 前提交交接记录。\r\n\r\n夜班交接\r\n\r\n夜班通过交接簿留档。\r\n",
  };
  const read = {
    authored: async (file) =>
      Object.hasOwn(local, file)
        ? Buffer.from(local[file])
        : fs.readFile(path.join(authored, file)),
    business: async (file) =>
      file === "budget.xlsx"
        ? workbook()
        : fs.readFile(
            path.join(benchmark, "ingestion-business/documents", file),
          ),
    complex: async (file) => fs.readFile(path.join(complex, file)),
    core: async (file) => core.get(file),
    legacy: async (file) => legacy.get(file),
  };
  return { read, converterVersion: converted.converterVersion };
}

async function prepare(output, python, font) {
  const annotationBytes = await fs.readFile(definition);
  const cases = validateCases(JSON.parse(annotationBytes));
  await fs.mkdir(output);
  try {
    const { read, converterVersion } = await sources(output, python, font);
    await fs.mkdir(path.join(output, "originals"));
    const originals = [];
    for (const sample of cases) {
      const bytes = await read[sample.source](sample.file);
      assert.ok(Buffer.isBuffer(bytes) && bytes.length, sample.file);
      await fs.writeFile(path.join(output, "originals", sample.file), bytes);
      originals.push({
        id: sample.id,
        file: sample.file,
        sha256: digest(bytes),
        bytes: bytes.length,
      });
    }
    await fs.writeFile(path.join(output, "cases.json"), annotationBytes);
    const inputManifest = {
      schema: "cross-format-inputs-v1",
      annotationSha256: digest(annotationBytes),
      fontSha256: digest(await fs.readFile(font)),
      converterVersion,
      originals,
    };
    await fs.writeFile(
      path.join(output, "manifest.json"),
      JSON.stringify(inputManifest, null, 2) + "\n",
    );
    await verify(output);
  } catch (error) {
    await fs.rm(output, { recursive: true, force: true });
    throw error;
  }
}

async function verify(output) {
  const [annotationBytes, manifestBytes] = await Promise.all([
    fs.readFile(path.join(output, "cases.json")),
    fs.readFile(path.join(output, "manifest.json")),
  ]);
  const cases = validateCases(JSON.parse(annotationBytes));
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.schema, "cross-format-inputs-v1");
  assert.equal(
    manifest.annotationSha256,
    digest(annotationBytes),
    "Annotations changed",
  );
  assert.deepEqual(
    manifest.originals.map(({ id, file }) => ({ id, file })),
    cases.map(({ id, file }) => ({ id, file })),
  );
  for (const source of manifest.originals) {
    const bytes = await fs.readFile(
      path.join(output, "originals", source.file),
    );
    assert.equal(
      digest(bytes),
      source.sha256,
      `Changed original: ${source.file}`,
    );
    assert.equal(bytes.length, source.bytes);
  }
  return {
    formats: Object.keys(groups).length,
    originals: cases.length,
    checks: cases.flatMap((sample) => sample.checks).length,
    manifestSha256: digest(manifestBytes),
  };
}

async function main(args) {
  const [mode, directory, python, font] = args;
  assert.ok(
    directory &&
      ((mode === "prepare" && args.length === 4 && python && font) ||
        (mode === "verify" && args.length === 2)),
    "Use prepare OUTPUT PYTHON FONT or verify OUTPUT",
  );
  const output = path.resolve(directory);
  if (mode === "prepare") await prepare(output, python, path.resolve(font));
  console.log(JSON.stringify(await verify(output)));
}

if (require.main === module)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
module.exports = { validateCases, verify };
