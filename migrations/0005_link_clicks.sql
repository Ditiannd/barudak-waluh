-- Short invite link click counters (TB-015 / BW-28, docs/DESIGN.md section 7).
-- Aggregate daily counts only; no IP addresses or personal data stored.
CREATE TABLE link_clicks (
  source TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source, day)
);

CREATE INDEX idx_link_clicks_day ON link_clicks (day);
