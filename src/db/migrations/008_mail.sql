-- The address a member mails Claude from, set and verified by the member:
-- the app mails a code there, and they type it in while signed in. Mail is
-- read only from verified addresses, and only when Gmail's DMARC check says
-- that address really sent it.
ALTER TABLE members ADD COLUMN email TEXT;
ALTER TABLE members ADD COLUMN email_verified_at TEXT;
ALTER TABLE members ADD COLUMN pending_email TEXT;
ALTER TABLE members ADD COLUMN email_code_hash TEXT;
ALTER TABLE members ADD COLUMN email_code_expires_at TEXT;
ALTER TABLE members ADD COLUMN email_code_attempts INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX members_email ON members(household_id, lower(email)) WHERE email IS NOT NULL;

-- Every message handled once, by its Message-ID, so a failed archive never runs it twice.
CREATE TABLE mail_log (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  message_key TEXT NOT NULL UNIQUE,
  thread_key TEXT NOT NULL,
  from_address TEXT NOT NULL,
  member_id TEXT,
  subject TEXT,
  status TEXT NOT NULL,
  summary TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX mail_log_thread ON mail_log(thread_key);

-- What Claude did for a message, and how to take each step back.
CREATE TABLE mail_actions (
  id TEXT PRIMARY KEY,
  mail_id TEXT NOT NULL REFERENCES mail_log(id) ON DELETE CASCADE,
  thread_key TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  target_id TEXT,
  undo_action TEXT,
  undo_args TEXT,
  created_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX mail_actions_thread ON mail_actions(thread_key);
