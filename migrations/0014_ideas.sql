-- TB-019 / BW-22: Suggestion board with voting and duplicate merging (docs/DESIGN.md section 7).
-- Expand-only migration: safe to apply ahead of Worker rollout.

CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  thread_id TEXT,
  merged_into_id INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS idea_votes (
  idea_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (idea_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_ideas_status_created ON ideas (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ideas_author ON ideas (author_id);
