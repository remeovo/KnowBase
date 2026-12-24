import type { SourceReference } from '../rag/source-reference';

export enum FeedbackCategory {
  AnswerWrong = 'answer_wrong',
  CitationWrong = 'citation_wrong',
  MissingMaterial = 'missing_material',
}

export enum FeedbackStatus {
  NeedsDiagnosis = 'needs_diagnosis',
  NeedsVerification = 'needs_verification',
  Verified = 'verified',
  Regression = 'regression',
}

export enum FeedbackCause {
  Materials = 'materials',
  Ingestion = 'ingestion',
  Retrieval = 'retrieval',
  Generation = 'generation',
  Unknown = 'unknown',
}

export interface FeedbackSource {
  sourceId: string;
  documentId: string;
  sourceReference: SourceReference;
}

export interface FeedbackCase {
  id: string;
  requestId: string;
  sourceId: string;
  category: FeedbackCategory;
  question: string;
  topK: number;
  note: string;
  sources: FeedbackSource[];
  createdAt: Date;
  regressionAddedAt: Date | null;
  revision: number;
  cause: FeedbackCause | null;
  repair: string | null;
  diagnosedAt: Date | null;
  recheckRequestId: string | null;
  recheckSources: FeedbackSource[] | null;
  verificationNote: string | null;
  verifiedAt: Date | null;
}
