-- Lasting facts the mail agent learned from the family's emails, like which school a kid goes to.
-- It reads them with every new email. Parents see and remove them in Settings.
CREATE TABLE mail_facts (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  mail_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX mail_facts_household ON mail_facts(household_id, created_at);
