DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'kh_wiki_page'::regclass
      AND conname = 'kh_wiki_page_author_id_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE kh_wiki_page DROP CONSTRAINT IF EXISTS kh_wiki_page_author_id_fkey;
    ALTER TABLE kh_wiki_page ADD CONSTRAINT kh_wiki_page_author_id_fkey
      FOREIGN KEY (author_id) REFERENCES kh_user(id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS kh_wiki_ownership_transfer (
  page_id UUID NOT NULL REFERENCES kh_wiki_page(id) ON DELETE CASCADE,
  state_version INTEGER NOT NULL CHECK (state_version > 1),
  previous_owner_id UUID NOT NULL,
  next_owner_id UUID NOT NULL CHECK (next_owner_id <> previous_owner_id),
  operator_id UUID NOT NULL,
  transferred_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (page_id, state_version)
);
