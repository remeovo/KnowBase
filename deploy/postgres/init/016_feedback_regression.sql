ALTER TABLE kh_answer_feedback
  ADD COLUMN IF NOT EXISTS regression_added_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS kh_answer_feedback_regression_idx
  ON kh_answer_feedback (regression_added_at DESC, id DESC)
  WHERE regression_added_at IS NOT NULL;
