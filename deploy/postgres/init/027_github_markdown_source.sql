ALTER TABLE kh_document ADD COLUMN IF NOT EXISTS source_withdrawn BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS kh_github_markdown_source (
  workspace_id UUID PRIMARY KEY REFERENCES kh_workspace(id) ON DELETE CASCADE,
  repository TEXT NOT NULL,
  directory TEXT NOT NULL,
  lease UUID,
  lease_until TIMESTAMPTZ,
  last_sync_at TIMESTAMPTZ,
  last_result JSONB
);

CREATE TABLE IF NOT EXISTS kh_github_markdown_file (
  workspace_id UUID NOT NULL REFERENCES kh_github_markdown_source(workspace_id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  blob TEXT NOT NULL,
  document_id UUID UNIQUE REFERENCES kh_document(id) ON DELETE SET NULL,
  content_id UUID NOT NULL,
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (workspace_id, path)
);
