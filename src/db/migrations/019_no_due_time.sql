-- Tasks no longer have a due time: one is open from show_at until expires_at.
-- due_at stays, always equal to expires_at, so an older build still reads and writes it.
UPDATE routines SET due_at = expires_at;
UPDATE tasks SET due_at = expires_at;
