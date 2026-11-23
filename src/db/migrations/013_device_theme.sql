-- Light, dark, or whatever the device prefers. An admin sets it per device.
ALTER TABLE devices ADD COLUMN theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark'));
