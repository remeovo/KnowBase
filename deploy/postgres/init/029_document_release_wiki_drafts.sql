ALTER TABLE kh_document_release
  ADD COLUMN IF NOT EXISTS wiki_drafts JSONB NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(wiki_drafts) = 'array');
