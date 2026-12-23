// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { parseRepairReport } from "./repair-report";
import { RepairReview } from "./repair-review";

afterEach(cleanup);

const correct = "季度结束后 10 个工作日内完成自查。";
const wrong = "培训发布后 20 个工作日内完成。";

function snapshot(quote: string, sourceVersion: number) {
  return {
    sourceVersion,
    sourceExcerpt: quote,
    recallRoutes: [
      { route: "keyword", candidates: [wrong, correct] },
      { route: "semantic", candidates: [correct, wrong] },
    ],
    context: [quote],
    answer: `${quote} [S1]`,
  };
}

function fixture() {
  return {
    schema: "knowbase-feedback-repair-v1",
    semanticBackend: "Milvus",
    complete: true,
    isolatedServicesRemoved: true,
    outboundFetches: 0,
    expectedCases: ["D01", "D03"],
    results: [
      {
        caseId: "D01",
        originalQuestion: "差旅上限？",
        topK: 5,
        before: snapshot("¥450", 1),
        after: snapshot("¥600", 2),
      },
      {
        caseId: "D03",
        originalQuestion: "季度安全自查多久完成？",
        topK: 1,
        before: snapshot(wrong, 1),
        after: snapshot(correct, 1),
      },
    ],
  };
}

function open(file: object) {
  const input = screen.getByLabelText("打开实验报告");
  fireEvent.change(input, { target: { files: [file] } });
}

it("shows both sets of evidence for each case and rejects an invalid replacement", async () => {
  render(<RepairReview />);
  open(new File([JSON.stringify(fixture())], "report.json"));
  const select = await screen.findByLabelText("选择复验问题");
  expect(
    within(screen.getByRole("region", { name: "修复后" })).getByText(
      "引用片段 · 文档版本 2",
    ),
  ).toBeDefined();
  fireEvent.change(select, { target: { value: "1" } });
  expect(screen.getByText("D03 · Milvus · Top 1")).toBeDefined();
  const before = within(screen.getByRole("region", { name: "修复前" }));
  const after = within(screen.getByRole("region", { name: "修复后" }));
  expect(before.getByText(`${wrong} [S1]`)).toBeDefined();
  expect(after.getByText(`${correct} [S1]`)).toBeDefined();
  const candidates = before.getByText("关键词召回 · 2 个片段").parentElement!;
  expect(within(candidates).getByText(correct)).toBeDefined();

  open(new File(["broken"], "report.json"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "无法打开报告",
  );
  expect(screen.queryByRole("region", { name: "修复前" })).toBeNull();
});

it("shows the latest report when two file reads finish out of order", async () => {
  render(<RepairReview />);
  let finishFirst: (value: string) => void = () => {};
  open({
    size: 100,
    text: () =>
      new Promise<string>((resolve) => {
        finishFirst = resolve;
      }),
  });
  open(
    new File(
      [JSON.stringify({ ...fixture(), semanticBackend: "Elasticsearch" })],
      "second.json",
    ),
  );
  await screen.findByText("D01 · Elasticsearch · Top 5");
  finishFirst(JSON.stringify(fixture()));
  await Promise.resolve();
  expect(screen.queryByText("D01 · Milvus · Top 5")).toBeNull();
});

it("rejects incomplete, mismatched or unverified reports", () => {
  for (const patch of [
    { complete: false },
    { outboundFetches: 1 },
    { isolatedServicesRemoved: false },
    { expectedCases: ["D03", "D01"] },
    { results: [] },
  ]) {
    expect(() =>
      parseRepairReport(JSON.stringify({ ...fixture(), ...patch })),
    ).toThrow();
  }
  const malformed = fixture();
  malformed.results[0].after.recallRoutes[1].route = "keyword";
  expect(() => parseRepairReport(JSON.stringify(malformed))).toThrow();
});
