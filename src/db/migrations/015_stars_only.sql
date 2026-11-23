-- Everything is stars now: screen-time minutes and money cents become stars 1 to 1.
-- The kind columns stay, since their CHECKs block DROP COLUMN, but only hold 'points'.
UPDATE ledger SET kind = 'points' WHERE kind <> 'points';
UPDATE tasks SET reward_kind = 'points' WHERE reward_kind <> 'points';
UPDATE routines SET reward_kind = 'points' WHERE reward_kind <> 'points';

-- Starter rewards for swapping stars, editable and removable like any other.
INSERT INTO catalog (id, household_id, title, icon, cost, created_at)
  SELECT lower(hex(randomblob(16))), id, 'Screen time, 15 min', '📱', 15, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM households;
INSERT INTO catalog (id, household_id, title, icon, cost, created_at)
  SELECT lower(hex(randomblob(16))), id, '$1 to spend', '💵', 100, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM households;
