-- Server bot roster metadata (TB-011 / BW-13, docs/DESIGN.md §7).
-- Bots are never people; hidden=1 excludes them from people counts, lists, and consent.
CREATE TABLE bot_roster (
  name TEXT PRIMARY KEY,
  purpose TEXT,
  link TEXT,
  hidden INTEGER NOT NULL DEFAULT 1
);

-- Prefilled official bot metadata from docs/BARUDAK-WALUH.md §6.
INSERT OR IGNORE INTO bot_roster (name, purpose, link, hidden) VALUES
  ('Jockie Music', 'Musik', 'https://www.jockiemusic.com/', 1),
  ('CIEL', 'Voice room sementara', 'https://discord.com/', 1),
  ('Make it a Quote', 'Gambar quote', 'https://discord.com/', 1);
