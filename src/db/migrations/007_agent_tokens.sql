-- Tokens Claude uses to call the API. A token with a member acts as that
-- member, minus what the AI may never do; one without acts as the AI itself,
-- with its own narrow scope. Only the hash is stored.
CREATE TABLE agent_tokens (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
