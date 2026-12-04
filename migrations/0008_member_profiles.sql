-- Member profile accent colour preferences (T-012 / BW-10, docs/DESIGN.md section 7).
CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY,
  accent TEXT NOT NULL DEFAULT 'red',
  updated_at INTEGER NOT NULL
);
