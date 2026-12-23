CREATE TABLE IF NOT EXISTS kh_answer_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL,
  reporter_id UUID NOT NULL REFERENCES kh_user(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('answer_wrong', 'citation_wrong', 'missing_material')),
  question TEXT NOT NULL,
  top_k INTEGER NOT NULL CHECK (top_k BETWEEN 1 AND 10),
  note TEXT NOT NULL,
  sources JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  revision INTEGER NOT NULL DEFAULT 1,
  cause TEXT CHECK (cause IN ('materials', 'ingestion', 'retrieval', 'generation', 'unknown')),
  repair TEXT,
  diagnosed_at TIMESTAMPTZ,
  recheck_request_id UUID,
  recheck_sources JSONB,
  verification_note TEXT,
  verified_at TIMESTAMPTZ,
  UNIQUE (request_id, source_id)
);

CREATE INDEX IF NOT EXISTS kh_answer_feedback_queue_idx
  ON kh_answer_feedback (created_at DESC, id DESC);
