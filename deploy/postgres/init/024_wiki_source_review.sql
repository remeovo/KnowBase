CREATE TABLE IF NOT EXISTS kh_wiki_source_review (
  page_id UUID NOT NULL,
  revision INTEGER NOT NULL,
  fingerprint TEXT NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  operator_id UUID NOT NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (page_id, revision, fingerprint),
  FOREIGN KEY (page_id, revision) REFERENCES kh_wiki_revision(page_id, revision) ON DELETE CASCADE
);
