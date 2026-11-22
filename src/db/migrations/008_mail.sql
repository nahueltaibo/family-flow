-- The address a member mails Claude from. Mail is trusted only from these,
-- and only when Gmail's DMARC check says the address really sent it.
ALTER TABLE members ADD COLUMN email TEXT;
CREATE UNIQUE INDEX members_email ON members(household_id, lower(email)) WHERE email IS NOT NULL;

-- Senders outside the family whose mail Claude may act on, on its own, like the school.
ALTER TABLE households ADD COLUMN mail_trusted_senders TEXT NOT NULL DEFAULT '[]';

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
