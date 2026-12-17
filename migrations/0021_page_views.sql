-- Privacy-friendly aggregate page-view counters (BW-18, docs/DESIGN.md section 7).
-- Aggregate daily counts per allow-listed public path only; zero cookies, zero IP storage.
CREATE TABLE page_views (
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path)
);

CREATE INDEX idx_page_views_day ON page_views (day);
