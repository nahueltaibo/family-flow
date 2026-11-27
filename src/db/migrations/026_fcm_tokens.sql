-- The Android app's Firebase Cloud Messaging token, for one member on one device.
-- Web Push subscriptions stay in push_subscriptions; the app's WebView has no Push API.
CREATE TABLE fcm_tokens (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_ok_at TEXT
);
CREATE INDEX fcm_tokens_member ON fcm_tokens(member_id);
