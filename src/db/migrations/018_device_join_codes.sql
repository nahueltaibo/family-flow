-- A device nobody has approved yet: it shows a code until an admin types it in on their own device.
-- It has no household and sees no names until then.
CREATE TABLE device_joins (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX device_joins_code ON device_joins(code);

-- Every device left must have been approved by an admin once, since a known device sees the family's names.
UPDATE devices SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE revoked_at IS NULL
  AND (shared_status IS NULL OR shared_status <> 'approved')
  AND NOT EXISTS (SELECT 1 FROM device_members dm WHERE dm.device_id = devices.id AND dm.status = 'approved');
