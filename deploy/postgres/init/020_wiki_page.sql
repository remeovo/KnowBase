CREATE TABLE IF NOT EXISTS kh_wiki_page (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES kh_workspace(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES kh_user(id) ON DELETE CASCADE,
  draft_revision INTEGER,
  published_revision INTEGER,
  latest_revision INTEGER NOT NULL DEFAULT 1 CHECK (latest_revision > 0),
  state_version INTEGER NOT NULL DEFAULT 1 CHECK (state_version >= latest_revision),
  CHECK (draft_revision IS DISTINCT FROM published_revision OR draft_revision IS NULL),
  CHECK (draft_revision <= latest_revision AND published_revision <= latest_revision)
);

CREATE UNIQUE INDEX IF NOT EXISTS kh_wiki_page_workspace_id_idx ON kh_wiki_page (workspace_id, id);

CREATE TABLE IF NOT EXISTS kh_wiki_revision (
  page_id UUID NOT NULL REFERENCES kh_wiki_page(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 140),
  sections JSONB NOT NULL CHECK (jsonb_typeof(sections) = 'array'),
  input_sources JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(input_sources) = 'array'),
  editor_id UUID REFERENCES kh_user(id) ON DELETE SET NULL,
  restored_from INTEGER,
  reviewer_id UUID REFERENCES kh_user(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  PRIMARY KEY (page_id, revision),
  CHECK (restored_from < revision),
  FOREIGN KEY (page_id, restored_from) REFERENCES kh_wiki_revision(page_id, revision)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'kh_wiki_page'::regclass AND conname = 'kh_wiki_page_draft_fk'
  ) THEN
    ALTER TABLE kh_wiki_page ADD CONSTRAINT kh_wiki_page_draft_fk
      FOREIGN KEY (id, draft_revision) REFERENCES kh_wiki_revision(page_id, revision);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'kh_wiki_page'::regclass AND conname = 'kh_wiki_page_published_fk'
  ) THEN
    ALTER TABLE kh_wiki_page ADD CONSTRAINT kh_wiki_page_published_fk
      FOREIGN KEY (id, published_revision) REFERENCES kh_wiki_revision(page_id, revision);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS kh_wiki_page_published_idx ON kh_wiki_page (workspace_id, id) WHERE published_revision IS NOT NULL;
CREATE INDEX IF NOT EXISTS kh_wiki_page_draft_idx ON kh_wiki_page (workspace_id, id) WHERE draft_revision IS NOT NULL;
CREATE INDEX IF NOT EXISTS kh_wiki_page_author_idx ON kh_wiki_page (author_id, workspace_id, id);
