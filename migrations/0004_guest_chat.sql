-- Guest chat tables and runtime kill-switch flags (TB-004 / BW-04, docs/DESIGN.md §7).
CREATE TABLE guest_messages (
  message_id TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL,
  nickname TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_guest_messages_created_at ON guest_messages (created_at);
CREATE INDEX idx_guest_messages_session ON guest_messages (session_hash, created_at);

CREATE TABLE guest_mutes (
  session_hash TEXT PRIMARY KEY,
  until INTEGER,
  by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE flags (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
