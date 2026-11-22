-- What someone should know about: a task waiting for their OK, a missed task,
-- a request. Shown in the app's bell, and pushed to their phone when it allows.
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX notifications_member ON notifications(member_id, created_at DESC);

-- A browser's Web Push subscription, for one member on one device.
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_ok_at TEXT
);

-- When the evening summary goes out, in the family's time zone, and to whom by email.
ALTER TABLE households ADD COLUMN summary_time TEXT NOT NULL DEFAULT '19:30';
ALTER TABLE members ADD COLUMN summary_email INTEGER NOT NULL DEFAULT 1;

-- One summary per person per day, however often the scheduler runs.
CREATE TABLE summary_log (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (member_id, date)
);
