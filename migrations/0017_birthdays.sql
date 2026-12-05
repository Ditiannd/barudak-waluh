-- TB-025 (BW-25): Opt-in member birthdays (day and month only; never store a birth year)
CREATE TABLE IF NOT EXISTS birthdays (
  user_id TEXT PRIMARY KEY,
  day INTEGER NOT NULL CHECK (day >= 1 AND day <= 31),
  month INTEGER NOT NULL CHECK (month >= 1 AND month <= 12),
  public INTEGER NOT NULL DEFAULT 0 CHECK (public IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_birthdays_month_day_public
  ON birthdays (month, day, public);
