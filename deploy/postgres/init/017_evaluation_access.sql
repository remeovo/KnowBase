ALTER TABLE kh_user
  ADD COLUMN IF NOT EXISTS super_admin BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT super_admin OR role = 'ADMIN'),
  ADD COLUMN IF NOT EXISTS evaluation_maintainer BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS kh_evaluation_draft (
  file_name TEXT PRIMARY KEY CHECK (file_name = 'cases.json'),
  content TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
