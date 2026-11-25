-- Every repeating routine has one or more schedules. A row with parent_id is
-- one kid's schedule, replacing that family schedule for that kid.
-- The routine row keeps mirroring the first schedule, so an older build still reads it.
CREATE TABLE routine_schedules (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES routine_schedules(id) ON DELETE CASCADE,
  member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
  day_types TEXT NOT NULL,
  weekdays TEXT,
  show_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  position INTEGER NOT NULL,
  CHECK ((parent_id IS NULL) = (member_id IS NULL))
);
CREATE INDEX routine_schedules_routine ON routine_schedules(routine_id, position);

INSERT INTO routine_schedules (id, routine_id, day_types, weekdays, show_at, expires_at, position)
  SELECT lower(hex(randomblob(16))), id, day_types, weekdays, show_at, expires_at, 0
  FROM routines WHERE once_date IS NULL;
