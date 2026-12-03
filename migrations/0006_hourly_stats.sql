-- Hourly online & voice activity snapshots for Jam ramai (TB-016 / BW-23, docs/DESIGN.md section 7).
-- Aggregate counts only (bots excluded); retained for 8 weeks (56 days).
CREATE TABLE hourly_stats (
  day TEXT NOT NULL,
  hour INTEGER NOT NULL,
  people_online INTEGER NOT NULL,
  voice_people INTEGER NOT NULL,
  PRIMARY KEY (day, hour)
);

CREATE INDEX idx_hourly_stats_day ON hourly_stats (day);
