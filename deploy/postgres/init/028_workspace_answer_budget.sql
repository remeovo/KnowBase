CREATE TABLE IF NOT EXISTS kh_workspace_answer_budget (
  workspace_id UUID PRIMARY KEY REFERENCES kh_workspace(id) ON DELETE CASCADE,
  window_day DATE NOT NULL,
  requests INTEGER NOT NULL CHECK (requests > 0)
);
