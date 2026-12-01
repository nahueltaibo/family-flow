-- Every shared screen runs the touch dashboard. A read-only one only shows it:
-- no PIN pad, nothing to tap.
ALTER TABLE devices ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0;

-- Wall displays so far only showed the day, so they stay read-only.
UPDATE devices SET read_only = 1 WHERE display = 1;
-- The old family screen becomes a touch dashboard, and its asks to become one end.
UPDATE devices SET display = 1, read_only = 0 WHERE shared_status = 'approved' AND display = 0;
UPDATE devices SET shared_status = NULL WHERE display = 0;
DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE display = 1);

-- How long a kid's session on a touch screen lasts without a touch, in seconds.
ALTER TABLE households ADD COLUMN wall_idle_seconds INTEGER NOT NULL DEFAULT 15;
-- When shared screens go black, as HH:MM in the family's time zone. Equal times mean never.
ALTER TABLE households ADD COLUMN screens_off_start TEXT NOT NULL DEFAULT '00:00';
ALTER TABLE households ADD COLUMN screens_off_end TEXT NOT NULL DEFAULT '06:00';
