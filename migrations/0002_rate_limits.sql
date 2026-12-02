-- Per-endpoint hashed-IP / user rate-limit buckets (docs/SECURITY.md section 8 & 10).
-- Timestamps are Unix seconds UTC. Never store raw IP addresses in bucket_key.
CREATE TABLE rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX idx_rate_limits_expires_at ON rate_limits (expires_at);
