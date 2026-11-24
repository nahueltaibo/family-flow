-- The server owner: the one member who may invite other families onto this server.
ALTER TABLE members ADD COLUMN super_admin INTEGER NOT NULL DEFAULT 0;

-- A server that's upgrading makes its first family's first admin the owner.
UPDATE members SET super_admin = 1
WHERE id = (
  SELECT m.id FROM members m
  JOIN households h ON h.id = m.household_id
  WHERE m.role = 'admin'
  ORDER BY h.created_at, h.rowid, m.created_at, m.rowid
  LIMIT 1
);

-- A one-time link that lets a friend set up their own family here. Only the token's hash is kept.
-- household_id is the family it created, once used.
CREATE TABLE household_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  household_id TEXT,
  revoked_at TEXT
);
