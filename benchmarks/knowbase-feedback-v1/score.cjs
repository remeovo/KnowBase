const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const cases = require("./cases.json").filter(
  (scenario) => scenario.split === "evaluation",
);
const key = new Map(
  require("./answer-key.json").map((entry) => [entry.id, entry]),
);

function median(values) {
  const sorted = values.toSorted((left, right) => left - right);
  const center = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[center]
    : (sorted[center - 1] + sorted[center]) / 2;
}

function score(firstSession, secondSession, manual) {
  const sessions = [firstSession, secondSession];
  const marks = new Map();
  for (const mark of manual) {
    const id = `${mark.assignment}/${mark.caseId}`;
    assert.ok(!marks.has(id), `Duplicate mark ${id}`);
    assert.equal(
      typeof mark.evidenceCorrect,
      "boolean",
      `Missing evidence judgment for ${id}`,
    );
    marks.set(id, mark.evidenceCorrect);
  }
  assert.equal(
    marks.size,
    cases.length * sessions.length,
    "Expected manual evidence judgments for both complete sessions",
  );

  const grouped = { baseline: [], prototype: [] };
  for (const [index, session] of sessions.entries()) {
    const assignment = index === 0 ? "reviewer-a" : "reviewer-b";
    assert.equal(session.schema, "knowbase-feedback-v1");
    assert.equal(session.assignment, assignment);
    assert.equal(
      session.records.length,
      cases.length,
      `Incomplete session ${assignment}`,
    );
    for (const [position, record] of session.records.entries()) {
      const scenario = cases[position];
      const mode =
        (position % 2 === 0) === (index === 1) ? "prototype" : "baseline";
      assert.equal(
        record.caseId,
        scenario.id,
        `Unexpected case order for ${assignment}`,
      );
      assert.equal(record.mode, mode);
      assert.ok(
        Number.isFinite(record.elapsedMs) && record.elapsedMs > 0,
        "Invalid elapsed time",
      );
      assert.ok(
        record.evidence?.trim() && record.action?.trim(),
        "Incomplete diagnosis",
      );
      const evidenceCorrect = marks.get(`${assignment}/${scenario.id}`);
      assert.equal(
        typeof evidenceCorrect,
        "boolean",
        `Missing mark for ${assignment}/${scenario.id}`,
      );
      grouped[mode].push({
        caseId: scenario.id,
        elapsedMs: record.elapsedMs,
        correct:
          evidenceCorrect && record.cause === key.get(scenario.id).reason,
      });
    }
  }

  const summarize = (records) => ({
    total: records.length,
    correct: records.filter((record) => record.correct).length,
    medianMs: median(records.map((record) => record.elapsedMs)),
    records,
  });
  const baseline = summarize(grouped.baseline);
  const prototype = summarize(grouped.prototype);
  const reduction =
    (baseline.medianMs - prototype.medianMs) / baseline.medianMs;
  return {
    baseline,
    prototype,
    medianTimeReduction: reduction,
    diagnosisAndTimeGate:
      prototype.correct >= 7 &&
      prototype.correct >= baseline.correct &&
      reduction >= 0.3,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 3) {
    console.error(
      "Usage: node score.cjs reviewer-a.json reviewer-b.json evidence-judgments.json",
    );
    process.exitCode = 1;
  } else {
    const result = score(
      ...args.map((file) => JSON.parse(readFileSync(file, "utf8"))),
    );
    console.log(JSON.stringify(result, null, 2));
  }
}

module.exports = { score };
