-- Staff queue items for reports, ban appeals, and tickets (T-029 / TB-022 / BW-11, BW-34).
CREATE TABLE queue_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  reporter_id TEXT NOT NULL,
  target_id TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  assignee_id TEXT,
  body TEXT NOT NULL,
  public_note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_queue_items_reporter ON queue_items (reporter_id, updated_at DESC);
CREATE INDEX idx_queue_items_status ON queue_items (status, created_at DESC);

CREATE TABLE staff_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_staff_notes_subject ON staff_notes (subject_id, created_at DESC);
