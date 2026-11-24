-- The next step of the setup wizard a new admin hasn't reached, or NULL once it's finished or skipped.
-- Families that exist already have done their setup, so they start at NULL.
ALTER TABLE households ADD COLUMN setup_step INTEGER;
