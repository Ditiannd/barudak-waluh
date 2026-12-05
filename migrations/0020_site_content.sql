-- Expand-safe migration for TB-012 (Website text editor: BW-14 / N1).
-- Stores Owner-edited plain-text copy overrides per allow-listed key and locale,
-- plus an append-only edit history table so previous revisions remain auditable and restorable.

CREATE TABLE IF NOT EXISTS site_content (
  key TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('id', 'en')),
  value TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (key, locale)
);

CREATE TABLE IF NOT EXISTS site_content_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('id', 'en')),
  value TEXT NOT NULL,
  previous_value TEXT,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_site_content_history_updated_at
  ON site_content_history (updated_at DESC, id DESC);
