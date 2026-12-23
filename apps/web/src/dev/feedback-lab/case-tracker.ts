import { causes, type Cause } from "./session";
import type { RepairReport } from "./repair-report";

export const caseStoreKey = "knowbase.feedback-cases.v1";
export const symptoms = ["答案有误", "引用不符", "缺少资料"] as const;
export const caseCauses = Object.keys(causes) as Cause[];

export interface FailureCase {
  id: string;
  createdAt: string;
  question: string;
  symptom: (typeof symptoms)[number];
  observed: string;
  expectedQuote: string;
  requestId: string;
  diagnosis?: { cause: Cause; evidence: string; change: string };
  verification?: {
    note: string;
    backend: RepairReport["semanticBackend"];
    reportCaseId: string;
  };
}

export function caseStatus(item: FailureCase) {
  if (item.verification) return "已复验";
  if (item.diagnosis) return "待复验";
  return "待归因";
}

function stringField(
  input: FormData,
  key: string,
  limit: number,
  required = true,
) {
  const field = input.get(key);
  const value = typeof field === "string" ? field.trim() : "";
  if ((required && !value) || value.length > limit)
    throw new Error("请完整填写必填项，并检查字数限制。");
  return value;
}

export function createFailureCase(input: FormData): FailureCase {
  const symptom = symptoms.find((item) => item === input.get("symptom"));
  if (!symptom) throw new Error("请选择反馈类型。");
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    question: stringField(input, "question", 1000),
    symptom,
    observed: stringField(input, "observed", 3000),
    expectedQuote: stringField(input, "expectedQuote", 2000, false),
    requestId: stringField(input, "requestId", 128, false),
  };
}

export function diagnose(item: FailureCase, input: FormData): FailureCase {
  if (item.verification) throw new Error("该案例已复验。");
  const cause = caseCauses.find((value) => value === input.get("cause"));
  if (!cause) throw new Error("请选择诊断原因。");
  return {
    ...item,
    expectedQuote: stringField(input, "expectedQuote", 2000),
    diagnosis: {
      cause,
      evidence: stringField(input, "evidence", 2000),
      change: stringField(input, "change", 2000),
    },
  };
}

const normalize = (text: string) =>
  text.normalize("NFC").replace(/\s+/gu, " ").trim();

export function compareCase(
  item: FailureCase,
  report: RepairReport,
  caseId: string,
) {
  const match = report.results.find((result) => result.caseId === caseId);
  if (
    !match ||
    normalize(match.originalQuestion) !== normalize(item.question) ||
    !item.expectedQuote.trim()
  )
    return null;
  const quote = normalize(item.expectedQuote);
  const containsQuote = (text: string) => normalize(text).includes(quote);
  return {
    beforeCandidates: match.before.recallRoutes.some(({ candidates }) =>
      candidates.some(containsQuote),
    ),
    afterCandidates: match.after.recallRoutes.some(({ candidates }) =>
      candidates.some(containsQuote),
    ),
    beforeContext: match.before.context.some(containsQuote),
    afterContext: match.after.context.some(containsQuote),
    afterSource: containsQuote(match.after.sourceExcerpt),
    beforeAnswer: match.before.answer,
    afterAnswer: match.after.answer,
  };
}

export function verifyCase(
  item: FailureCase,
  report: RepairReport,
  caseId: string,
  input: FormData,
): FailureCase {
  if (!item.diagnosis || item.verification) throw new Error("请先完成归因。");
  const result = compareCase(item, report, caseId);
  if (
    !result?.afterContext ||
    !result.afterSource ||
    input.get("reviewed") !== "on"
  )
    throw new Error("修复后的上下文和引用都要包含预期证据，并须人工核对答案。");
  return {
    ...item,
    verification: {
      note: stringField(input, "note", 2000),
      backend: report.semanticBackend,
      reportCaseId: caseId,
    },
  };
}
