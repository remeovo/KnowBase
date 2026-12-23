const assert = require("node:assert/strict");
const {
  fixture,
  upload,
  publish,
  remove,
} = require("../access-lifecycle/fixtures.cjs");
const {
  readAnswer,
  reachedRecall,
  reachedGeneration,
} = require("./repair-observation.cjs");

async function verifyRankingRepair(ctx, scenario) {
  const { question, repair, trace } = scenario;
  const rule = fixture("feedback-self-check");
  const training = fixture("feedback-training");
  const correct = await publish(
    ctx,
    await upload(ctx, { ...rule, text: `${rule.text}\n\n${repair.quote}` }),
  );
  const misleading = await publish(
    ctx,
    await upload(ctx, {
      ...training,
      text: `${training.text}\n\n## ${question}\n\n${question}\n\n${trace.selected}`,
    }),
  );
  // The small result budget makes an otherwise valid candidate easy to miss.
  const initial = await readAnswer(ctx, question, misleading, 1);
  assert.ok(initial.source.excerpt.includes(trace.selected));
  assert.ok(reachedRecall(initial.trace, correct, repair.quote));
  assert.ok(!reachedGeneration(initial.trace, correct, repair.quote));
  assert.ok(reachedGeneration(initial.trace, misleading, trace.selected));

  // Compare a larger result budget on the same data. The fixture answers
  // verbatim from the first fragment, so report evidence coverage and the
  // fixture's answer separately.
  const wider = await readAnswer(ctx, question, misleading, 2);
  assert.ok(reachedGeneration(wider.trace, correct, repair.quote));
  assert.ok(wider.evidence.answer.includes(trace.selected));
  assert.ok(!wider.evidence.answer.includes(repair.quote));
  const trainingQuestion = "培训发布后多久完成？";
  const trainingBefore = await readAnswer(ctx, trainingQuestion, misleading, 1);
  assert.ok(trainingBefore.evidence.answer.includes(trace.selected));

  // Fix the overlapping label in the training document. The 20-day training
  // rule remains valid and published. The correct source is not modified.
  const route = `/documents/${misleading.id}`;
  await ctx.actors.owner("PUT", `${route}/content`, {
    markdown: `${training.text}\n\n## 内部培训安排\n\n${trace.selected}`,
  });
  const revised = await publish(ctx, misleading);
  const rechecked = await readAnswer(ctx, question, correct, 1);
  assert.ok(rechecked.source.excerpt.includes(repair.quote));
  assert.ok(reachedRecall(rechecked.trace, revised, trace.selected));
  assert.ok(reachedGeneration(rechecked.trace, correct, repair.quote));
  assert.ok(!reachedGeneration(rechecked.trace, revised, trace.selected));
  const trainingAfter = await readAnswer(ctx, trainingQuestion, revised, 1);
  assert.ok(trainingAfter.evidence.answer.includes(trace.selected));
  await ctx.actors.reader("GET", initial.sourceUrl, undefined, 409);
  await remove(ctx, revised);
  await remove(ctx, correct);

  return {
    caseId: scenario.id,
    originalQuestion: question,
    topK: 1,
    before: initial.evidence,
    after: rechecked.evidence,
    correctInRecallBeforeRepair: true,
    correctInGenerationBeforeRepair: false,
    correctInGenerationAfterRepair: true,
    trainingStillInRecallAfterRepair: true,
    sameCorrectSourceVersion: correct.version,
    oldTrainingReference: 409,
    targetedComparison: {
      widerResultBudget: { topK: 2, evidence: wider.evidence },
      trainingControl: {
        question: trainingQuestion,
        before: trainingBefore.evidence,
        after: trainingAfter.evidence,
      },
    },
  };
}

module.exports = { verifyRankingRepair };
