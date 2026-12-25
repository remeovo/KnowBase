CREATE TABLE IF NOT EXISTS kh_team (
  name VARCHAR(128) PRIMARY KEY CHECK (btrim(name) <> '')
);

-- Preserve the exact names used for existing team access checks.
INSERT INTO kh_team (name)
SELECT team FROM kh_user WHERE team IS NOT NULL AND btrim(team) <> ''
UNION
SELECT team FROM kh_document WHERE team IS NOT NULL AND btrim(team) <> ''
ON CONFLICT (name) DO NOTHING;
