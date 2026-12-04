-- Member event RSVPs (TB-006 / BW-06, BW-10).
CREATE TABLE event_rsvps (
  event_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'going',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, user_id)
);

CREATE INDEX idx_event_rsvps_user_id ON event_rsvps (user_id, updated_at DESC);
