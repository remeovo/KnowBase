// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FeedbackLab } from "./feedback-lab";
import { assignedCases, reviewExport } from "./session";

afterEach(cleanup);

it("assigns every evaluation case to opposite modes without practice cases", () => {
  const first = assignedCases("reviewer-a");
  const second = assignedCases("reviewer-b");
  expect(first.map(({ scenario }) => scenario.id)).toEqual(
    second.map(({ scenario }) => scenario.id),
  );
  expect(first.filter(({ mode }) => mode === "baseline")).toHaveLength(4);
  expect(first.every(({ mode }, index) => mode !== second[index].mode)).toBe(
    true,
  );
  expect(first.every(({ scenario }) => scenario.split === "evaluation")).toBe(
    true,
  );
  expect(assignedCases("practice")).toHaveLength(4);
});

it("records a diagnosis, separates verification and advances to the control case", () => {
  render(<FeedbackLab />);
  fireEvent.click(screen.getByRole("button", { name: "进入实验" }));
  fireEvent.click(screen.getByRole("button", { name: "打开用户报告并计时" }));
  expect(screen.getByRole("heading", { name: "重排结果" })).toBeDefined();
  expect(screen.queryByRole("form", { name: "复查修复" })).toBeNull();
  const diagnosis = screen.getByRole("form", { name: "记录诊断" });
  fireEvent.change(within(diagnosis).getByLabelText("问题原因"), {
    target: { value: "sources" },
  });
  fireEvent.change(within(diagnosis).getByLabelText("判断依据"), {
    target: { value: "新版未发布" },
  });
  fireEvent.change(within(diagnosis).getByLabelText("修复后怎么验证"), {
    target: { value: "查原问题" },
  });
  fireEvent.submit(diagnosis);
  const repair = screen.getByRole("form", { name: "复查修复" });
  fireEvent.change(within(repair).getByLabelText("复查结果"), {
    target: { value: "verified" },
  });
  fireEvent.change(within(repair).getByLabelText("判定依据"), {
    target: { value: "新版显示 ¥600/晚" },
  });
  fireEvent.submit(repair);
  expect(screen.getByText(/已记录 1\/4/)).toBeDefined();
  const exportButton = screen.getByRole<HTMLButtonElement>("button", {
    name: "下载记录",
  });
  expect(exportButton.disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "打开用户报告并计时" }));
  expect(screen.queryByRole("heading", { name: "重排结果" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重排结果" }));
  expect(screen.getByRole("heading", { name: "重排结果" })).toBeDefined();
});

it("exports typed judgments without the fixture body", () => {
  const record = {
    caseId: "V01",
    mode: "baseline",
    cause: "sources",
    elapsedMs: 120,
    evidence: "原件",
    action: "复查",
  } as const;
  expect(reviewExport("reviewer-a", "2026-12-23T00:00:00Z", [record])).toEqual({
    schema: "knowbase-feedback-v1",
    assignment: "reviewer-a",
    startedAt: "2026-12-23T00:00:00Z",
    records: [record],
  });
});

it.each(["reviewer-a", "reviewer-b"] as const)(
  "exports a complete %s evaluation through the download button",
  async (assignment) => {
    const write = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:feedback-evaluation");
    let exportedFilename: string | undefined;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        exportedFilename = this.download;
      });
    try {
      render(<FeedbackLab />);
      fireEvent.change(screen.getByLabelText("选择实验分组"), {
        target: { value: assignment },
      });
      fireEvent.click(screen.getByRole("button", { name: "进入实验" }));
      const assigned = assignedCases(assignment);
      for (const { scenario, mode } of assigned) {
        fireEvent.click(
          screen.getByRole("button", { name: "打开用户报告并计时" }),
        );
        expect(
          screen.getByRole("heading", { name: scenario.question }),
        ).toBeDefined();
        expect(
          Boolean(screen.queryByRole("group", { name: "切换排查工具" })),
        ).toBe(mode === "baseline");
        const form = screen.getByRole("form", { name: "记录诊断" });
        fireEvent.change(within(form).getByLabelText("问题原因"), {
          target: { value: "unknown" },
        });
        fireEvent.change(within(form).getByLabelText("判断依据"), {
          target: { value: "验证记录" },
        });
        fireEvent.change(within(form).getByLabelText("修复后怎么验证"), {
          target: { value: "核对导出" },
        });
        fireEvent.submit(form);
      }
      expect(screen.getByRole("status").textContent).toContain("本组已完成");
      fireEvent.click(screen.getByRole("button", { name: "下载记录" }));
      expect(exportedFilename).toBe(`knowbase-feedback-${assignment}.json`);
      const [blob] = write.mock.calls[0];
      const exported = JSON.parse(await (blob as Blob).text());
      expect(exported.assignment).toBe(assignment);
      expect(exported.records).toEqual(
        assigned.map(({ scenario, mode }) => ({
          caseId: scenario.id,
          mode,
          elapsedMs: expect.any(Number),
          cause: "unknown",
          evidence: "验证记录",
          action: "核对导出",
        })),
      );
    } finally {
      click.mockRestore();
      write.mockRestore();
    }
  },
);
