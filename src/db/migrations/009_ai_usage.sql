-- One row per Claude call the server makes, so each family's use can be seen,
-- capped and charged for. cost_usd is Claude's own estimate at list prices.
CREATE TABLE ai_usage (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT,
  source TEXT NOT NULL,
  ref_id TEXT,
  month TEXT NOT NULL,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  credential TEXT NOT NULL CHECK (credential IN ('server', 'household')),
  created_at TEXT NOT NULL
);
CREATE INDEX ai_usage_month ON ai_usage(household_id, month);

-- A cap on tokens (input plus output) per calendar month; null means no cap.
ALTER TABLE households ADD COLUMN ai_monthly_token_limit INTEGER;
-- The family's own Claude credential, encrypted with the server's key. Without
-- one, the server's credential is used.
ALTER TABLE households ADD COLUMN ai_credential_kind TEXT CHECK (ai_credential_kind IN ('subscription', 'api_key'));
ALTER TABLE households ADD COLUMN ai_credential_enc TEXT;
ALTER TABLE households ADD COLUMN ai_credential_hint TEXT;
ALTER TABLE households ADD COLUMN ai_credential_set_at TEXT;
