const assert = require("node:assert/strict");
const { test } = require("node:test");
const { score } = require("./score.cjs");
const key = require("./answer-key.json").filter((item) =>
  item.id.startsWith("V"),
);

function fixture() {
  const sessions = ["reviewer-a", "reviewer-b"].map((assignment, reviewer) => ({
    schema: "knowbase-feedback-v1",
    assignment,
    records: key.map(({ id, reason }, position) => {
      const baseline = position % 2 === reviewer;
      return {
        caseId: id,
        mode: baseline ? "baseline" : "prototype",
        elapsedMs: baseline ? 100 : 70,
        cause: reason,
        evidence: "证据",
        action: "复查方法",
      };
    }),
  }));
  const marks = sessions.flatMap((session) =>
    session.records.map(({ caseId }) => ({
      assignment: session.assignment,
      caseId,
      evidenceCorrect: true,
    })),
  );
  return [...sessions, marks];
}

test("scores a complete crossover using both reason and evidence", () => {
  const inputs = fixture();
  const result = score(...inputs);
  assert.equal(result.baseline.total, 8);
  assert.equal(result.prototype.correct, 8);
  assert.equal(result.medianTimeReduction, 0.3);
  assert.equal(result.diagnosisAndTimeGate, true);

  inputs[2].find(
    (mark) => mark.assignment === "reviewer-b" && mark.caseId === "V01",
  ).evidenceCorrect = false;
  const worse = score(...inputs);
  assert.equal(worse.prototype.correct, 7);
  assert.equal(worse.diagnosisAndTimeGate, false);
});

test("rejects incomplete or misassigned sessions", () => {
  const inputs = fixture();
  inputs[0].records.pop();
  assert.throws(() => score(...inputs), /Incomplete session/);
  const invalid = fixture();
  invalid[1].records[0].mode = "baseline";
  assert.throws(() => score(...invalid));
  const noMark = fixture();
  noMark[2].pop();
  assert.throws(() => score(...noMark), /Expected manual evidence/);
});
