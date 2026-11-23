-- Notices move to the archive a day after they arrive and are deleted 30 days after that.
ALTER TABLE notifications ADD COLUMN archived_at TEXT;
CREATE INDEX notifications_active ON notifications(member_id, archived_at);
