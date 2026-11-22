-- Where the family lives, for the weather. Empty until an admin sets it.
ALTER TABLE households ADD COLUMN location_name TEXT;
ALTER TABLE households ADD COLUMN latitude REAL;
ALTER TABLE households ADD COLUMN longitude REAL;

-- Wall-clock dates and times in the household's time zone, so a weekly event
-- stays at 4:00 across a daylight-saving change. A null start_time is all day.
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  location TEXT,
  notes TEXT,
  start_date TEXT NOT NULL,
  start_time TEXT,
  end_date TEXT NOT NULL,
  end_time TEXT,
  rrule TEXT,
  exdates TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX events_household ON events(household_id, start_date);

-- No rows means the event is for the whole family.
CREATE TABLE event_members (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, member_id)
);

-- Read-only calendar links (ICS), like a school calendar or a Google Calendar's private address.
CREATE TABLE feeds (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  color TEXT NOT NULL,
  last_fetched_at TEXT,
  last_ok_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);

-- A feed's occurrences in the window around today, replaced on every fetch.
-- Timed ones hold UTC instants; all-day ones hold dates, end exclusive.
CREATE TABLE feed_events (
  feed_id TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  all_day INTEGER NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL
);
CREATE INDEX feed_events_feed ON feed_events(feed_id, start);

CREATE TABLE weather (
  household_id TEXT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  fetched_at TEXT NOT NULL,
  data TEXT NOT NULL
);
