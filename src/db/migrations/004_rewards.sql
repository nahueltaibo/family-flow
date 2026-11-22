ALTER TABLE households ADD COLUMN bonus_points INTEGER NOT NULL DEFAULT 10;

-- Append-only. A balance is the sum of its rows; an undo or a correction is
-- another row, never an edit.
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('points', 'minutes', 'cents')),
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('task', 'bonus', 'redeem', 'payout', 'correction')),
  task_id TEXT,
  bonus_date TEXT,
  redemption_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX ledger_member ON ledger(member_id, id);
CREATE INDEX ledger_task ON ledger(task_id) WHERE task_id IS NOT NULL;

-- Things points buy, made by a parent.
CREATE TABLE catalog (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  icon TEXT,
  cost INTEGER NOT NULL CHECK (cost > 0),
  created_at TEXT NOT NULL
);

-- Title and cost are copied, so a later catalog edit doesn't rewrite history.
CREATE TABLE redemptions (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  catalog_id TEXT REFERENCES catalog(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  icon TEXT,
  cost INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT
);
CREATE INDEX redemptions_household ON redemptions(household_id, status);
