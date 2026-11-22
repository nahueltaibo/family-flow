-- A shared screen, like the kitchen frame, is a device approved for the whole
-- family rather than for one person.
ALTER TABLE devices ADD COLUMN shared_status TEXT CHECK (shared_status IN ('pending', 'approved', 'rejected'));
ALTER TABLE devices ADD COLUMN shared_requested_at TEXT;

-- A session on a shared screen ends after this many seconds without a request,
-- so a member's view never stays open for the next person. Null on own devices.
ALTER TABLE sessions ADD COLUMN idle_seconds INTEGER;

-- When the shared screen dims for the night, as HH:MM in the family's time zone.
ALTER TABLE households ADD COLUMN night_start TEXT NOT NULL DEFAULT '20:30';
ALTER TABLE households ADD COLUMN night_end TEXT NOT NULL DEFAULT '06:30';
