ALTER TABLE kh_wiki_revision ADD COLUMN IF NOT EXISTS related_page_ids UUID[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(related_page_ids) <= 6);
