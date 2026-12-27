-- A kid's tablet: locked until stars turn into minutes, one star for one minute.
CREATE TABLE tablets (
  member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  daily_limit INTEGER NOT NULL DEFAULT 60 CHECK (daily_limit > 0),
  -- HH:MM in the family's timezone, both or neither. The end can be the next morning.
  bed_start TEXT,
  bed_end TEXT,
  -- A parent's Lock now stays until a parent unlocks.
  parent_locked INTEGER NOT NULL DEFAULT 0,
  -- What the tablet last said. NULL until the app there first checks in.
  reported_at TEXT,
  screen_on INTEGER NOT NULL DEFAULT 0,
  counting INTEGER NOT NULL DEFAULT 0,
  can_lock INTEGER,
  -- Set once parents are told the lock went quiet, until it checks in again.
  quiet_told INTEGER NOT NULL DEFAULT 0
);
-- A tablet belongs to one kid, so its lock knows whose minutes to count.
CREATE UNIQUE INDEX tablets_device ON tablets(device_id) WHERE device_id IS NOT NULL;

-- One row per kid and day. A new day has none, so unused minutes end at midnight.
CREATE TABLE tablet_days (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  -- The kid asked for their minutes, so stars earned after that add on by themselves.
  asked INTEGER NOT NULL DEFAULT 0,
  -- Minutes bought with stars, and minutes a parent gave.
  claimed INTEGER NOT NULL DEFAULT 0,
  extra INTEGER NOT NULL DEFAULT 0,
  used_seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (member_id, date)
);

-- The reason CHECK gains 'tablet', and SQLite can only change a CHECK by rebuilding the table.
CREATE TABLE ledger_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('points', 'minutes', 'cents')),
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('task', 'bonus', 'redeem', 'payout', 'correction', 'penalty', 'tablet')),
  task_id TEXT,
  bonus_date TEXT,
  redemption_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  house_rule_id TEXT
);
INSERT INTO ledger_new (id, household_id, member_id, kind, amount, reason, task_id, bonus_date, redemption_id, note, created_at, created_by, house_rule_id)
  SELECT id, household_id, member_id, kind, amount, reason, task_id, bonus_date, redemption_id, note, created_at, created_by, house_rule_id FROM ledger;
DROP TABLE ledger;
ALTER TABLE ledger_new RENAME TO ledger;
CREATE INDEX ledger_member ON ledger(member_id, id);
CREATE INDEX ledger_task ON ledger(task_id) WHERE task_id IS NOT NULL;
