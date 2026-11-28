-- What each person's phone was last told is pending: one row per group
-- ('needs' for parents, 'tasks' for kids), so a summary is only sent when it changes.
CREATE TABLE phone_summaries (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  items TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (member_id, channel)
);
