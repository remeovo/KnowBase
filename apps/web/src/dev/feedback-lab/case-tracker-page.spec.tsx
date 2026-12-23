// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CaseTrackerPage } from "./case-tracker-page";
import { readCases, saveCase } from "./case-storage";
import {
  caseStoreKey,
  compareCase,
  createFailureCase,
  verifyCase,
} from "./case-tracker";

const question = "季度安全自查多久完成？";
const quote = "季度结束后 10 个工作日内完成。";
const wrong = "培训发布后 20 个工作日内完成。";

function snapshot(text: string) {
  return {
    sourceVersion: 1,
    sourceExcerpt: text,
    recallRoutes: [
      { route: "keyword" as const, candidates: [quote, wrong] },
      { route: "semantic" as const, candidates: [] },
    ],
    context: [text],
    answer: text,
  };
}

function report(after = quote) {
  return {
    schema: "knowbase-feedback-repair-v1",
    complete: true,
    outboundFetches: 0,
    isolatedServicesRemoved: true,
    semanticBackend: "Milvus" as const,
    expectedCases: ["D03"],
    results: [
      {
        caseId: "D03",
        originalQuestion: question,
        topK: 1,
        before: snapshot(wrong),
        after: snapshot(after),
      },
    ],
  };
}

function fill(form: HTMLElement, label: string, value: string) {
  fireEvent.change(within(form).getByLabelText(label), { target: { value } });
}

function formData(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("collects a case, saves attribution, verifies an exact report and survives a reload", async () => {
  const component = render(<CaseTrackerPage />);
  const create = screen.getByRole("form", { name: "新增错例" });
  fill(create, "原问题", question);
  fill(create, "错误回答或现象", wrong);
  fireEvent.submit(create);
  expect(readCases(localStorage)[0].question).toBe(question);

  const triage = screen.getByRole("form", { name: "归因与定向修复" });
  fill(triage, "归因", "retrieval");
  fill(triage, "归因证据", "入候选但未入上下文");
  fill(triage, "单项修复", "修改培训标题");
  fill(triage, "用于复验的原句", quote);
  fireEvent.submit(triage);
  expect(readCases(localStorage)[0].diagnosis?.cause).toBe("retrieval");

  const verify = screen.getByRole("form", { name: "录入复验" });
  function importReport(data: ReturnType<typeof report>) {
    fireEvent.change(within(verify).getByLabelText("复验报告"), {
      target: { files: [new File([JSON.stringify(data)], "report.json")] },
    });
  }
  await act(async () => importReport(report(wrong)));
  expect(
    within(verify).getByRole<HTMLButtonElement>("button", {
      name: "标记已复验",
    }).disabled,
  ).toBe(true);
  await act(async () => importReport(report()));
  expect(within(verify).getByText("无 → 有")).toBeDefined();
  fireEvent.click(within(verify).getByRole("checkbox"));
  fill(verify, "复验结论", "上下文和引用均包含 10 日条款，人工核对答案正确");
  fireEvent.submit(verify);
  expect(readCases(localStorage)[0].verification?.reportCaseId).toBe("D03");
  component.unmount();
  render(<CaseTrackerPage />);
  expect(
    screen.getByRole("button", { name: /季度安全自查.*已复验/ }),
  ).toBeDefined();
});

it("requires the original question, usable evidence, and an explicit answer review", () => {
  const item = {
    ...createFailureCase(
      formData({
        question,
        symptom: "答案有误",
        observed: wrong,
        expectedQuote: quote,
      }),
    ),
    diagnosis: {
      cause: "retrieval" as const,
      evidence: "证据",
      change: "修复",
    },
  };
  const data = report();
  expect(
    compareCase({ ...item, question: "别的问题" }, data, "D03"),
  ).toBeNull();
  expect(compareCase(item, data, "D03")).toMatchObject({
    beforeCandidates: true,
    beforeContext: false,
    afterContext: true,
  });
  expect(() =>
    verifyCase(item, data, "D03", formData({ note: "待核对" })),
  ).toThrow(/人工核对/);
});

it("preserves existing storage on stale writes and corrupt data", () => {
  const item = createFailureCase(
    formData({ question, symptom: "答案有误", observed: wrong }),
  );
  saveCase(localStorage, item);
  saveCase(localStorage, { ...item, observed: "新记录" }, item);
  expect(() =>
    saveCase(localStorage, { ...item, observed: "过期编辑" }, item),
  ).toThrow(/另一个页面/);
  expect(readCases(localStorage)[0].observed).toBe("新记录");
  localStorage.setItem(caseStoreKey, "broken");
  expect(() => saveCase(localStorage, item)).toThrow();
  expect(localStorage.getItem(caseStoreKey)).toBe("broken");
});
