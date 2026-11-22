CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('shopping', 'todo', 'packing', 'other')),
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE list_items (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  quantity TEXT,
  category TEXT,
  note TEXT,
  done_at TEXT,
  done_by TEXT,
  added_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX list_items_list ON list_items(list_id, created_at);

-- What the family buys, keyed by the lower-cased name: its aisle and when it
-- was last bought. It feeds "buy again" and guesses an aisle for new items.
CREATE TABLE item_memory (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name_key TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT,
  quantity TEXT,
  times_bought INTEGER NOT NULL DEFAULT 0,
  last_bought_at TEXT,
  PRIMARY KEY (household_id, name_key)
);
