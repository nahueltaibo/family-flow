-- Phone, tablet or laptop, guessed from the browser when the device joins. Unknown stays NULL.
ALTER TABLE devices ADD COLUMN kind TEXT CHECK (kind IN ('phone', 'tablet', 'laptop'));
ALTER TABLE device_joins ADD COLUMN kind TEXT CHECK (kind IN ('phone', 'tablet', 'laptop'));

-- Devices from before this guess from their starting name, like "Chrome on iPhone".
UPDATE devices SET kind = CASE
  WHEN name LIKE '%iPad%' OR name LIKE '%Android tablet%' THEN 'tablet'
  WHEN name LIKE '%iPhone%' OR name LIKE '%Android phone%' THEN 'phone'
  WHEN name LIKE '%Windows%' OR name LIKE '%Mac%' OR name LIKE '%Chromebook%' OR name LIKE '%Linux%' THEN 'laptop'
END
WHERE display = 0 AND (shared_status IS NULL OR shared_status <> 'approved');
