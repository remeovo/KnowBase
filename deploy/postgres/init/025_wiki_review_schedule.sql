CREATE TABLE IF NOT EXISTS kh_wiki_review_schedule (
  page_id UUID PRIMARY KEY REFERENCES kh_wiki_page(id) ON DELETE CASCADE,
  due_on DATE,
  schedule_version INTEGER NOT NULL CHECK (schedule_version > 0),
  reviewed_revision INTEGER,
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
  CHECK ((reviewed_revision IS NULL) = (reviewed_at IS NULL)),
  CHECK ((reviewed_revision IS NULL) = (reviewed_by IS NULL)),
  FOREIGN KEY (page_id, reviewed_revision) REFERENCES kh_wiki_revision(page_id, revision) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS kh_wiki_review_schedule_due_idx
  ON kh_wiki_review_schedule (due_on, page_id) WHERE due_on IS NOT NULL;
