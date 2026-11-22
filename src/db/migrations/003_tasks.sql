-- Replaces the default day types for one date, for the household (member_id NULL)
-- or for one member. An empty list means none, like a sick day.
CREATE TABLE day_overrides (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
  types TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX day_overrides_unique ON day_overrides(household_id, date, IFNULL(member_id, ''));

CREATE TABLE routines (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  icon TEXT,
  day_types TEXT NOT NULL,
  weekdays TEXT,
  show_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  reward_kind TEXT NOT NULL CHECK (reward_kind IN ('points', 'minutes', 'cents')),
  reward_amount INTEGER NOT NULL CHECK (reward_amount >= 0),
  needs_approval INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE routine_members (
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  PRIMARY KEY (routine_id, member_id)
);

-- One task for one member on one day, from a routine or made by hand.
-- Times are UTC instants; date is the household's calendar date.
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  routine_id TEXT REFERENCES routines(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  icon TEXT,
  show_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  reward_kind TEXT NOT NULL,
  reward_amount INTEGER NOT NULL,
  needs_approval INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  done_by TEXT,
  done_late INTEGER,
  review TEXT CHECK (review IN ('pending', 'approved', 'rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE UNIQUE INDEX tasks_routine_day ON tasks(routine_id, member_id, date) WHERE routine_id IS NOT NULL;
CREATE INDEX tasks_household_date ON tasks(household_id, date);
