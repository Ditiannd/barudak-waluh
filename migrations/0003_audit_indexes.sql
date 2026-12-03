-- Indexes for security_events (90-day retention) and audit_log (1-year retention) (docs/SECURITY.md §12).
CREATE INDEX idx_security_events_created_at ON security_events (created_at);
CREATE INDEX idx_security_events_kind_created_at ON security_events (kind, created_at);
CREATE INDEX idx_audit_log_created_at ON audit_log (created_at);
