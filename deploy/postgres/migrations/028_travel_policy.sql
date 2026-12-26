CREATE TABLE IF NOT EXISTS kh_travel_policy (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES kh_workspace(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES kh_document(id) ON DELETE CASCADE,
  document_version INTEGER NOT NULL CHECK (document_version > 0),
  content_id UUID NOT NULL,
  generation UUID NOT NULL,
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  quote TEXT NOT NULL CHECK (char_length(quote) BETWEEN 1 AND 1000),
  city TEXT NOT NULL,
  traveler TEXT NOT NULL,
  starts_on DATE NOT NULL,
  ends_before DATE,
  amount_fen INTEGER NOT NULL CHECK (amount_fen >= 0),
  approved_amount_fen INTEGER CHECK (approved_amount_fen >= amount_fen),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  revision INTEGER NOT NULL DEFAULT 1,
  reviewed_by UUID NOT NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (ends_before IS NULL OR ends_before > starts_on)
);

CREATE INDEX IF NOT EXISTS kh_travel_policy_lookup
  ON kh_travel_policy (workspace_id, city, traveler, starts_on) WHERE enabled;
CREATE INDEX IF NOT EXISTS kh_travel_policy_workspace_list
  ON kh_travel_policy (workspace_id, id);
CREATE INDEX IF NOT EXISTS kh_travel_policy_document
  ON kh_travel_policy (document_id);
