-- The link that joins an online event, opened from its location instead of a map.
ALTER TABLE events ADD COLUMN link TEXT;
ALTER TABLE feed_events ADD COLUMN link TEXT;
