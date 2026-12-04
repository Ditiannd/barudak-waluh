-- TB-020 / BW-21: Member of the week nominations, hidden-tally votes, and winners (docs/DESIGN.md section 7).
-- Expand-only migration: safe to apply ahead of Worker rollout.

CREATE TABLE IF NOT EXISTS motw_nominations (
  week TEXT NOT NULL,
  nominee_id TEXT NOT NULL,
  nominator_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (week, nominator_id)
);

CREATE TABLE IF NOT EXISTS motw_votes (
  week TEXT NOT NULL,
  voter_id TEXT NOT NULL,
  nominee_id TEXT NOT NULL,
  PRIMARY KEY (week, voter_id)
);

CREATE TABLE IF NOT EXISTS motw_winners (
  week TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  announced_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_motw_nominations_week_nominee ON motw_nominations (week, nominee_id);
CREATE INDEX IF NOT EXISTS idx_motw_votes_week_nominee ON motw_votes (week, nominee_id);
