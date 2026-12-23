import {
  caseCauses,
  caseStoreKey,
  symptoms,
  type FailureCase,
} from "./case-tracker";

function isFailureCase(value: unknown): value is FailureCase {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<FailureCase>;
  return (
    typeof item.id === "string" &&
    typeof item.createdAt === "string" &&
    typeof item.question === "string" &&
    typeof item.observed === "string" &&
    typeof item.expectedQuote === "string" &&
    typeof item.requestId === "string" &&
    item.symptom !== undefined &&
    symptoms.includes(item.symptom) &&
    (item.diagnosis === undefined ||
      Boolean(
        item.diagnosis &&
        caseCauses.includes(item.diagnosis.cause) &&
        typeof item.diagnosis.evidence === "string" &&
        typeof item.diagnosis.change === "string",
      )) &&
    (item.verification === undefined ||
      Boolean(
        item.diagnosis &&
        item.verification &&
        typeof item.verification.note === "string" &&
        typeof item.verification.reportCaseId === "string" &&
        ["Milvus", "Elasticsearch"].includes(item.verification.backend),
      ))
  );
}

export function readCases(storage: Storage): FailureCase[] {
  const raw = storage.getItem(caseStoreKey);
  if (raw === null) return [];
  let items: unknown;
  try {
    items = JSON.parse(raw);
  } catch {
    throw new Error("本地错例记录无法读取，原记录已保留。");
  }
  if (
    !Array.isArray(items) ||
    !items.every(isFailureCase) ||
    new Set(items.map(({ id }) => id)).size !== items.length
  )
    throw new Error("本地错例记录无法读取，原记录已保留。");
  return items;
}

export function saveCase(
  storage: Storage,
  item: FailureCase,
  previous?: FailureCase,
) {
  const cases = readCases(storage);
  const current = cases.find((entry) => entry.id === item.id);
  if (JSON.stringify(current) !== JSON.stringify(previous))
    throw new Error("案例已在另一个页面更新，请刷新后重试。");
  const next = current
    ? cases.map((entry) => (entry.id === item.id ? item : entry))
    : [item, ...cases];
  storage.setItem(caseStoreKey, JSON.stringify(next));
  return next;
}
