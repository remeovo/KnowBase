interface RecallRoute {
  route: "keyword" | "semantic";
  candidates: string[];
}

export interface RepairEvidence {
  sourceVersion: number;
  sourceExcerpt: string;
  recallRoutes: RecallRoute[];
  context: string[];
  answer: string;
}

export interface RepairReport {
  semanticBackend: "Elasticsearch" | "Milvus";
  results: {
    caseId: string;
    originalQuestion: string;
    topK: number;
    before: RepairEvidence;
    after: RepairEvidence;
  }[];
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a report object");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error("Missing report text");
  return value;
}

function positiveInteger(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("Invalid report integer");
  return value;
}

function items<T>(value: unknown, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error("Missing report array");
  return value.map(read);
}

function evidence(input: unknown): RepairEvidence {
  const value = object(input);
  const recallRoutes = items(value.recallRoutes, (item): RecallRoute => {
    const { route, candidates } = object(item);
    if (route !== "keyword" && route !== "semantic")
      throw new Error("Invalid recall route");
    return { route, candidates: items(candidates, text) };
  });
  if (
    recallRoutes.length !== 2 ||
    new Set(recallRoutes.map(({ route }) => route)).size !== 2
  )
    throw new Error("Expected both recall routes");
  return {
    sourceVersion: positiveInteger(value.sourceVersion),
    sourceExcerpt: text(value.sourceExcerpt),
    recallRoutes,
    context: items(value.context, text),
    answer: text(value.answer),
  };
}

export function parseRepairReport(json: string): RepairReport {
  const value = object(JSON.parse(json));
  if (
    value.schema !== "knowbase-feedback-repair-v1" ||
    value.complete !== true ||
    value.outboundFetches !== 0 ||
    value.isolatedServicesRemoved !== true
  )
    throw new Error("Expected a completed isolated repair report");
  const semanticBackend = value.semanticBackend;
  if (semanticBackend !== "Elasticsearch" && semanticBackend !== "Milvus")
    throw new Error("Unknown semantic backend");
  const results = items(value.results, (item) => {
    const step = object(item);
    return {
      caseId: text(step.caseId),
      originalQuestion: text(step.originalQuestion),
      topK: positiveInteger(step.topK),
      before: evidence(step.before),
      after: evidence(step.after),
    };
  });
  const expected = items(value.expectedCases, text);
  if (
    !results.length ||
    results.length !== expected.length ||
    new Set(expected).size !== expected.length ||
    results.some(({ caseId }, index) => caseId !== expected[index])
  )
    throw new Error("Report cases do not match its expected cases");
  return { semanticBackend, results };
}
