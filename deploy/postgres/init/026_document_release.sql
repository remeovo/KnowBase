CREATE TABLE IF NOT EXISTS kh_document_release (
  document_id UUID PRIMARY KEY REFERENCES kh_document(id) ON DELETE CASCADE,
  base_version INTEGER NOT NULL CHECK (base_version > 0),
  content_id UUID NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('DRAFT', 'PENDING_REVIEW', 'REJECTED', 'BUILDING')),
  submitted_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  reviewed_by VARCHAR(128),
  rejection_reason TEXT,
  search_generation UUID,
  rag_generation UUID,
  kg_generation UUID
);
CREATE INDEX IF NOT EXISTS kh_document_release_review_idx
  ON kh_document_release (submitted_at, document_id) WHERE state = 'PENDING_REVIEW';
