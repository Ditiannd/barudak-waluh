-- TB-024 / BW-32: Newcomer welcome flow checklist progress (docs/DESIGN.md section 7).
-- Expand-only migration: safe to apply ahead of Worker rollout.

CREATE TABLE IF NOT EXISTS welcome_progress (
  user_id TEXT NOT NULL,
  step TEXT NOT NULL,
  done_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, step)
);
