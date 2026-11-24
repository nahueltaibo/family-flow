-- An invite goes to one email address, and whoever opens the link proves they read that inbox
-- with a code sent there. The invited admin names their own family, so label now holds the address.
ALTER TABLE household_invites ADD COLUMN email TEXT;
ALTER TABLE household_invites ADD COLUMN code_hash TEXT;
ALTER TABLE household_invites ADD COLUMN code_expires_at TEXT;
ALTER TABLE household_invites ADD COLUMN code_sent_at TEXT;
ALTER TABLE household_invites ADD COLUMN code_attempts INTEGER NOT NULL DEFAULT 0;

-- Links made before this have no address to send a code to, so they stop working.
UPDATE household_invites SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE email IS NULL AND used_at IS NULL AND revoked_at IS NULL;
