CREATE TABLE IF NOT EXISTS kh_workspace (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(128) NOT NULL CHECK (btrim(name) <> ''),
  kind TEXT NOT NULL CHECK (kind IN ('PERSONAL', 'ORGANIZATION')),
  owner_id UUID UNIQUE REFERENCES kh_user(id) ON DELETE RESTRICT,
  CHECK ((kind = 'PERSONAL') = (owner_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS kh_workspace_team (
  workspace_id UUID NOT NULL REFERENCES kh_workspace(id) ON DELETE CASCADE,
  name VARCHAR(128) NOT NULL CHECK (btrim(name) <> ''),
  PRIMARY KEY (workspace_id, name)
);

CREATE TABLE IF NOT EXISTS kh_workspace_member (
  workspace_id UUID NOT NULL REFERENCES kh_workspace(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES kh_user(id) ON DELETE CASCADE,
  role kh_user_role_enum NOT NULL DEFAULT 'MEMBER',
  team VARCHAR(128),
  evaluation_maintainer BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (workspace_id, user_id),
  FOREIGN KEY (workspace_id, team) REFERENCES kh_workspace_team(workspace_id, name)
);
CREATE INDEX IF NOT EXISTS kh_workspace_member_user_idx ON kh_workspace_member (user_id, workspace_id);

-- The legacy workspace row is the one-time backfill marker. Re-running the
-- migration must not restore access for members subsequently removed.
DO $$
BEGIN
  INSERT INTO kh_workspace (id, name, kind)
  VALUES ('00000000-0000-4000-8000-000000000001', '原工作区', 'ORGANIZATION')
  ON CONFLICT (id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO kh_workspace_team (workspace_id, name)
    SELECT '00000000-0000-4000-8000-000000000001', name FROM kh_team;
    INSERT INTO kh_workspace_member (workspace_id, user_id, role, team, evaluation_maintainer)
    SELECT '00000000-0000-4000-8000-000000000001', id, role,
      CASE WHEN btrim(team) <> '' THEN team END, evaluation_maintainer
    FROM kh_user;
  END IF;
END $$;

ALTER TABLE kh_document ADD COLUMN IF NOT EXISTS workspace_id UUID NOT NULL
  DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES kh_workspace(id);
CREATE INDEX IF NOT EXISTS kh_document_workspace_status_idx ON kh_document (workspace_id, status);

ALTER TABLE kh_answer_feedback ADD COLUMN IF NOT EXISTS workspace_id UUID NOT NULL
  DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES kh_workspace(id);
CREATE INDEX IF NOT EXISTS kh_feedback_workspace_date_idx ON kh_answer_feedback (workspace_id, created_at DESC, id DESC);

ALTER TABLE kh_evaluation_draft ADD COLUMN IF NOT EXISTS workspace_id UUID NOT NULL
  DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES kh_workspace(id);
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'kh_evaluation_draft'::regclass
      AND conname = 'kh_evaluation_draft_pkey' AND cardinality(conkey) = 1
  ) THEN
    ALTER TABLE kh_evaluation_draft DROP CONSTRAINT kh_evaluation_draft_pkey,
      ADD PRIMARY KEY (workspace_id, file_name);
  END IF;
END $$;
