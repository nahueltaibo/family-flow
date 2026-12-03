-- The all-done bonus is paid when a day ends. The last day the scheduler settled,
-- so each pass looks only at days that ended since, and a restart catches up.
ALTER TABLE households ADD COLUMN bonus_settled_through TEXT;
