-- TB-021 / BW-24: Giveaways and polls with cryptographic draws and audit records (docs/DESIGN.md section 7).
-- Expand-only migration: safe to apply ahead of Worker rollout.

CREATE TABLE IF NOT EXISTS giveaways (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  options TEXT,
  winners INTEGER,
  required_role_id TEXT,
  ends_at INTEGER NOT NULL,
  message_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  result_json TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS giveaway_entries (
  giveaway_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  choice TEXT,
  PRIMARY KEY (giveaway_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_giveaways_status_ends ON giveaways (status, ends_at);
