-- A birthday on each person, and events the Today page counts down to.
ALTER TABLE members ADD COLUMN birthday TEXT;
ALTER TABLE events ADD COLUMN countdown INTEGER NOT NULL DEFAULT 0;
