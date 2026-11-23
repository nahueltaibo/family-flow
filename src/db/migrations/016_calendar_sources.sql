-- Where public holidays come from: 'CA-ON', 'US-NY' and so on, 'off', or NULL
-- until it's worked out from the weather town.
ALTER TABLE households ADD COLUMN holiday_region TEXT;

-- 'link' is a calendar link a person added; 'holidays' is the one the region makes.
ALTER TABLE feeds ADD COLUMN kind TEXT NOT NULL DEFAULT 'link';
-- Who added the link. Only they change it; an admin can also turn it off or remove it.
ALTER TABLE feeds ADD COLUMN added_by TEXT REFERENCES members(id) ON DELETE SET NULL;
ALTER TABLE feeds ADD COLUMN only_me INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feeds ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE feeds ADD COLUMN marks_days_off INTEGER NOT NULL DEFAULT 0;

-- Who a feed that marks days off affects, and by what: PA days, breaks, or both.
CREATE TABLE feed_members (
  feed_id TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  pa_days INTEGER NOT NULL DEFAULT 1,
  breaks INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (feed_id, member_id)
);

-- A day change a feed made. NULL means a person made it, and a feed never touches it.
ALTER TABLE day_overrides ADD COLUMN source_feed_id TEXT;
ALTER TABLE day_overrides ADD COLUMN source_uid TEXT;
CREATE INDEX day_overrides_source ON day_overrides(source_feed_id, date);
