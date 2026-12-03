-- Indexes for server-side sessions and single-use OAuth states (T-011 / SECURITY.md §4).
CREATE INDEX idx_sessions_user_id ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (idle_expires, absolute_expires);
CREATE INDEX idx_oauth_states_expires ON oauth_states (expires_at);
