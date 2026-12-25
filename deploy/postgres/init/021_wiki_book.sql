CREATE TABLE IF NOT EXISTS kh_wiki_book (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES kh_workspace(id) ON DELETE CASCADE,
  browse_key UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 140),
  description TEXT NOT NULL CHECK (char_length(description) <= 500),
  structure_version INTEGER NOT NULL DEFAULT 1 CHECK (structure_version > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS kh_wiki_book_workspace_id_idx ON kh_wiki_book (workspace_id, id);
CREATE INDEX IF NOT EXISTS kh_wiki_book_workspace_browse_idx ON kh_wiki_book (workspace_id, browse_key);

CREATE TABLE IF NOT EXISTS kh_wiki_book_entry (
  workspace_id UUID NOT NULL,
  book_id UUID NOT NULL,
  page_id UUID NOT NULL UNIQUE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 16),
  PRIMARY KEY (book_id, position),
  FOREIGN KEY (workspace_id, book_id) REFERENCES kh_wiki_book(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, page_id) REFERENCES kh_wiki_page(workspace_id, id) ON DELETE CASCADE
);
