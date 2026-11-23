-- A routine is required (made for each chosen person) or optional (on the job board,
-- where a kid takes it). 'one' means one kid takes it; 'each' means each kid can do it once.
ALTER TABLE routines ADD COLUMN kind TEXT NOT NULL DEFAULT 'required' CHECK (kind IN ('required', 'optional'));
ALTER TABLE routines ADD COLUMN claim TEXT CHECK (claim IN ('one', 'each'));
-- Every kid, including ones added later, instead of routine_members.
ALTER TABLE routines ADD COLUMN any_kid INTEGER NOT NULL DEFAULT 0;
-- Runs on this one date instead of on day types.
ALTER TABLE routines ADD COLUMN once_date TEXT;
-- An optional task shows on a kid's board only once their open required tasks are done.
ALTER TABLE routines ADD COLUMN required_first INTEGER NOT NULL DEFAULT 1;

-- Copied from the routine, so a taken job stays optional after its routine goes.
ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'required';
ALTER TABLE tasks ADD COLUMN claim TEXT;
CREATE INDEX tasks_routine_date ON tasks(routine_id, date) WHERE routine_id IS NOT NULL;

-- Fixed costs for taking stars, sorted by how often they're used.
CREATE TABLE house_rules (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK (cost > 0),
  uses INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX house_rules_household ON house_rules(household_id, uses);

-- The reason CHECK gains 'penalty', and SQLite can only change a CHECK by rebuilding the table.
CREATE TABLE ledger_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('points', 'minutes', 'cents')),
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('task', 'bonus', 'redeem', 'payout', 'correction', 'penalty')),
  task_id TEXT,
  bonus_date TEXT,
  redemption_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  house_rule_id TEXT
);
INSERT INTO ledger_new (id, household_id, member_id, kind, amount, reason, task_id, bonus_date, redemption_id, note, created_at, created_by)
  SELECT id, household_id, member_id, kind, amount, reason, task_id, bonus_date, redemption_id, note, created_at, created_by FROM ledger;
DROP TABLE ledger;
ALTER TABLE ledger_new RENAME TO ledger;
CREATE INDEX ledger_member ON ledger(member_id, id);
CREATE INDEX ledger_task ON ledger(task_id) WHERE task_id IS NOT NULL;
