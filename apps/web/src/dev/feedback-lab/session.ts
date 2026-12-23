import cases from "../../../../../benchmarks/knowbase-feedback-v1/cases.json";

export const protocol = "knowbase-feedback-v1";
export type Scenario = (typeof cases)[number];
export type Assignment = "practice" | "reviewer-a" | "reviewer-b";
export type Mode = "baseline" | "prototype";

export const causes = {
  sources: "资料缺失或版本过期",
  ingestion: "解析或分块缺失",
  retrieval: "检索或重排漏掉证据",
  answer: "生成时未正确使用证据",
  unknown: "现有信息不足以判断",
};
export type Cause = keyof typeof causes;

type ReviewItem = { scenario: Scenario; mode: Mode };

export function assignedCases(assignment: Assignment): ReviewItem[] {
  if (assignment === "practice") {
    return cases
      .filter((scenario) => scenario.split === "development")
      .map((scenario, index) => ({
        scenario,
        mode: index % 2 === 0 ? "prototype" : "baseline",
      }));
  }
  const sample = cases.filter((scenario) => scenario.split === "evaluation");
  const secondReviewer = assignment === "reviewer-b";
  return sample.map((scenario, index) => ({
    scenario,
    mode: (index % 2 === 0) === secondReviewer ? "prototype" : "baseline",
  }));
}

export interface Review {
  caseId: string;
  mode: Mode;
  elapsedMs: number;
  cause: Cause;
  evidence: string;
  action: string;
  repairCheck?: { outcome: "verified" | "unresolved"; note: string };
}

export function reviewExport(
  assignment: Assignment,
  startedAt: string,
  reviews: Review[],
) {
  return {
    schema: protocol,
    assignment,
    startedAt,
    records: reviews,
  };
}
