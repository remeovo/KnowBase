const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { ConfigService } = require("@nestjs/config");
const { load } = require("../runtime.cjs");
const { readFrozen } = require("./measure.cjs");
const { requestBudget } = require("../answer-output/request-budget.cjs");
const { providerRelay } = require("../../model-gateway/provider-relay.cjs");
const { startGateway } = require("../../model-gateway/environment.cjs");
const { cleanupAll } = require("../complex-quality/delivery-environment.cjs");
const { AnswerPromptService } = load("answer/answer-prompt.service.js");
const { ANSWER_MODEL_MAX_OUTPUT_TOKENS } = load("answer/answer-budget.js");

async function prepare(input, measurements, values) {
  assert.equal(values.model, "deepseek-flash");
  const { identity, cases } = await readFrozen(input);
  const raw = await fs.readFile(measurements);
  const observed = JSON.parse(raw);
  assert.equal(observed.status, "collected");
  assert.equal(observed.cleanupVerified, true);
  assert.equal(observed.manifestSha256, identity.manifestSha256);
  assert.equal(observed.cases.length, cases.length);
  const format = values.format;
  assert.ok(!format || cases.some((sample) => sample.format === format));
  const ids = values.cases === undefined ? [] : values.cases.split(",");
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => cases.some((sample) => sample.id === id)));
  assert.ok(!format || !ids.length, "Use --cases or --format");
  const prompts = new AnswerPromptService();
  const positions = cases.flatMap((sample, index) => {
    const row = observed.cases[index];
    assert.equal(row.id, sample.id);
    if (format && sample.format !== format) return [];
    if (ids.length && !ids.includes(sample.id)) return [];
    assert.equal(row.queries.length, sample.checks.length);
    return sample.checks.map((check, i) => {
      const query = row.queries[i];
      assert.equal(query.position, i + 1);
      assert.equal(query.question, check.question);
      assert.ok(Array.isArray(query.items));
      const prompt = prompts.build(query.question, query.items);
      return {
        id: sample.id + "/" + query.position,
        items: query.items,
        prompt,
      };
    });
  });
  const planned = positions.map(({ id, prompt, items }) => ({
    id,
    sources: items.length,
    initialBytes: Buffer.byteLength(prompt),
    repairBytes: Buffer.byteLength(prompts.repair(prompt)),
  }));
  const plan = {
    schema: "cross-format-stage-one-answers-v1",
    model: values.model,
    rounds: 1,
    ...(format ? { format } : {}),
    ...(ids.length ? { caseIds: ids } : {}),
    maxCalls: positions.length * 2,
    maxTokens: Number(values["max-tokens"]),
    maxOutputTokensPerCall: ANSWER_MODEL_MAX_OUTPUT_TOKENS,
    positions: planned,
    measurementsSha256: createHash("sha256").update(raw).digest("hex"),
  };
  requestBudget(plan);
  return { plan, positions, prompts };
}

async function execute({ plan, positions, prompts }, values, output) {
  const meter = requestBudget(plan);
  const report = { plan, status: "running", rows: [] };
  const save = () =>
    fs.writeFile(
      path.join(output, "answers.private.json"),
      JSON.stringify(
        {
          ...report,
          budget: meter.snapshot(),
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
  let relay, gateway;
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
    const { LiteLlmChatModelService } = load(
      "answer/litellm-chat-model.service.js",
    );
    const { AnswerGenerationService } = load(
      "answer/answer-generation.service.js",
    );
    const { runWithAnswerDeadline } = load("answer/answer-execution.js");
    const model = new LiteLlmChatModelService(
      new ConfigService({
        LITELLM_BASE_URL: gateway.origin + "/v1",
        LITELLM_API_KEY: gateway.key,
        LITELLM_MODEL: plan.model,
      }),
    );
    const generation = new AnswerGenerationService(model, prompts);
    for (const position of positions) {
      assert.equal(meter.snapshot().stopReason, null);
      const row = { id: position.id };
      report.rows.push(row);
      const before = meter.snapshot().calls;
      try {
        row.result = await runWithAnswerDeadline(() =>
          generation.generate(position.prompt, position.items),
        );
      } catch (error) {
        row.error = error.code || error.name;
        throw error;
      } finally {
        row.calls = meter.snapshot().calls - before;
        await save();
      }
      console.log(row.id, row.result.outcome, row.calls);
      assert.equal(meter.snapshot().stopReason, null);
    }
    report.status = "collected";
  } catch (error) {
    report.status = "stopped";
    report.error = meter.snapshot().stopReason || error.code || error.name;
    throw new Error(report.error);
  } finally {
    try {
      await cleanupAll([() => gateway?.close(), () => relay?.close()]);
    } finally {
      await save();
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: "boolean" },
      model: { type: "string" },
      format: { type: "string" },
      cases: { type: "string" },
      "max-tokens": { type: "string" },
      "gateway-config": { type: "string" },
      "gateway-python": { type: "string" },
      "reviewed-plan": { type: "string" },
    },
  });
  assert.equal(positionals.length, 3);
  const [input, measurements, output] = positionals.map((value) =>
    path.resolve(value),
  );
  const prepared = await prepare(input, measurements, values);
  if (values.execute) {
    const reviewed = JSON.parse(await fs.readFile(values["reviewed-plan"]));
    assert.deepEqual(prepared.plan, reviewed);
  }
  await fs.mkdir(output, { mode: 0o700 });
  await fs.writeFile(
    path.join(output, "plan.json"),
    JSON.stringify(prepared.plan, null, 2) + "\n",
    { mode: 0o600 },
  );
  if (values.execute) await execute(prepared, values, output);
  else console.log(JSON.stringify(prepared.plan));
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
  });
module.exports = { prepare };
