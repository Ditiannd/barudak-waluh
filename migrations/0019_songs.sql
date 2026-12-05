-- TB-028 (BW-26): Community playlist song suggestions and votes
CREATE TABLE IF NOT EXISTS songs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS song_votes (
  song_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (song_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_songs_created_at
  ON songs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_songs_author_created
  ON songs (author_id, created_at DESC);
