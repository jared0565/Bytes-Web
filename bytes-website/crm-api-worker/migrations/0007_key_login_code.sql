-- The admin-key login (the admin key, then a 6-digit code) has no user record, so nothing remembered which
-- code it last took, and one code could sign in twice while it was valid. The step of the last code taken
-- is kept here, in one row. Idempotent: the worker also makes this table on first use
-- (ensureAccountSchema), so it may already exist when this runs.
CREATE TABLE IF NOT EXISTS admin_key_2fa (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_step INTEGER NOT NULL DEFAULT 0
);
