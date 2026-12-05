-- TB-027 (BW-31): Showcase for member screenshots (R2) and clip links (YouTube/Twitch)
CREATE TABLE IF NOT EXISTS showcase (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'clip')),
  r2_key TEXT,
  content_type TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  url TEXT,
  caption TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_showcase_status_created
  ON showcase (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_showcase_author_created
  ON showcase (author_id, created_at DESC);
