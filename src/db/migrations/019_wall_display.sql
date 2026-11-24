-- A wall display only shows the family's day: nobody signs in on it and it changes nothing.
-- An admin approves it with the code it shows, like any new device.
ALTER TABLE devices ADD COLUMN display INTEGER NOT NULL DEFAULT 0;
