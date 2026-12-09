const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { load } = require("../runtime.cjs");
const { measure, readFrozen } = require("./measure.cjs");
const { fingerprint, root } = require("../complex-quality/trace.cjs");
const { requestBudget } = require("../answer-output/request-budget.cjs");
const { providerRelay } = require("../../model-gateway/provider-relay.cjs");
const { startGateway } = require("../../model-gateway/environment.cjs");

async function prepare(input, values) {
  assert.equal(values.model, "deepseek-flash");
  const { identity, cases } = await readFrozen(input);
  const manifest = JSON.parse(
    await fs.readFile(path.join(input, "manifest.json")),
  );
  const imageIds = new Set(
    cases
      .filter((sample) => sample.format === "image")
      .map((sample) => sample.id),
  );
  const { VISUAL_DESCRIPTION_STRATEGY } = load(
    "documents/parsing/vision/visual-description-prompt.js",
  );
  const plan = {
    schema: "cross-format-image-evidence-v1",
    manifestSha256: identity.manifestSha256,
    model: values.model,
    rounds: 1,
    maxCalls: imageIds.size,
    maxTokens: Number(values["max-tokens"]),
    images: manifest.originals.filter((sample) => imageIds.has(sample.id)),
    visualStrategy: VISUAL_DESCRIPTION_STRATEGY,
    compiledSha256: (await fingerprint(path.join(root, "apps/api/dist/src")))
      .sha256,
  };
  requestBudget(plan);
  return plan;
}

async function execute(input, output, plan, values) {
  const meter = requestBudget(plan);
  let relay, gateway;
  const outcome = { status: "running" };
  const save = () =>
    fs.writeFile(
      path.join(output, "usage.json"),
      JSON.stringify(
        {
          ...outcome,
          ...meter.snapshot(),
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
  await save();
  try {
    const config = JSON.parse(await fs.readFile(values["gateway-config"]));
    relay = await providerRelay({
      baseURL: config.DEEPSEEK_BASE_URL,
      apiKey: config.DEEPSEEK_API_KEY,
      budget: meter,
      output: path.join(output, "telemetry.private.jsonl"),
    });
    gateway = await startGateway({
      upstream: relay.baseURL,
      output,
      python: values["gateway-python"],
    });
    let attempts = 0;
    const observations = await measure(
      input,
      path.join(output, "measured"),
      {
        DOCUMENT_PARSER: "mineru",
        MINERU_BASE_URL: process.env.MINERU_BASE_URL,
        MINERU_TIER: "flash",
        MINERU_TIMEOUT_MS: 90000,
        IMAGE_ANALYSIS_MODE: "ocr",
        XLS_EVIDENCE_PYTHON: process.env.XLS_EVIDENCE_PYTHON,
      },
      {
        settings: {
          IMAGE_ANALYSIS_MODE: "auto",
          LITELLM_BASE_URL: gateway.origin + "/v1",
          LITELLM_API_KEY: gateway.key,
          VISION_MODEL: plan.model,
          VISION_MODEL_REVISION:
            "DeepSeek-V4.1-Flash-1017-official-doc-2026-12-05",
        },
        async checkpoint(row) {
          await save();
          assert.equal(
            meter.snapshot().stopReason,
            null,
            "Visual supplier failed",
          );
          assert.equal(meter.snapshot().calls, ++attempts);
          assert.ok(
            row.saved && row.chunks?.length,
            "Visual document did not reach the index",
          );
        },
      },
    );
    assert.equal(observations.status, "collected");
    assert.equal(meter.snapshot().calls, plan.maxCalls);
    outcome.status = "collected";
  } catch (error) {
    outcome.status = "stopped";
    outcome.error = meter.snapshot().stopReason || error.code || error.name;
    throw new Error(outcome.error);
  } finally {
    try {
      await save();
    } finally {
      try {
        await gateway?.close();
      } finally {
        await relay?.close();
      }
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: "boolean" },
      model: { type: "string" },
      "max-tokens": { type: "string" },
      "gateway-config": { type: "string" },
      "gateway-python": { type: "string" },
      "reviewed-plan": { type: "string" },
    },
  });
  assert.equal(positionals.length, 2);
  const [input, output] = positionals.map((part) => path.resolve(part));
  const plan = await prepare(input, values);
  if (values.execute)
    assert.deepEqual(
      plan,
      JSON.parse(await fs.readFile(values["reviewed-plan"])),
    );
  await fs.mkdir(output, { mode: 0o700 });
  await fs.writeFile(
    path.join(output, "plan.json"),
    JSON.stringify(plan, null, 2) + "\n",
    { mode: 0o600 },
  );
  if (values.execute) await execute(input, output, plan, values);
  else console.log(JSON.stringify(plan));
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
  });
module.exports = { prepare };
