-- TB-018 / BW-20: Mabar finder (looking-for-group board, docs/DESIGN.md section 7).
-- Expand-only migration: safe to apply ahead of Worker rollout.

CREATE TABLE IF NOT EXISTS lfg_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id TEXT NOT NULL,
  game TEXT NOT NULL,
  note TEXT,
  starts_at INTEGER NOT NULL,
  slots INTEGER NOT NULL,
  thread_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lfg_joins (
  post_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_lfg_posts_status_starts ON lfg_posts (status, starts_at);
CREATE INDEX IF NOT EXISTS idx_lfg_posts_author_status ON lfg_posts (author_id, status);
