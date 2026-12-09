-- Account settings (docs/superpowers/specs/2026-12-09-account-settings-design.md).
-- Apply to the worker's database, chatbot-db (npm run migrate:remote).
--
-- Every statement here is safe to apply at any time, before or after the worker has run: the deploy
-- applies no migrations, so the worker makes the schema itself on first use (ensureAccountSchema), and
-- that includes the two users columns this file cannot add safely. SQLite has no ADD COLUMN IF NOT
-- EXISTS, and a column the worker already added would make an ALTER here fail. The columns are:
--   users.name_locked    INTEGER NOT NULL DEFAULT 0  -- a name edited in Account settings is kept
--   users.picture_locked INTEGER NOT NULL DEFAULT 0  -- likewise the photo

-- One user record per address, whatever its case (checked on production 2026-12-09: no address had two)
UPDATE users SET email = lower(trim(email)) WHERE email IS NOT NULL AND email <> lower(trim(email));

-- 2FA, kept in D1 so that a change takes effect everywhere at once
CREATE TABLE IF NOT EXISTS user_2fa (
    user_id INTEGER PRIMARY KEY,
    secret TEXT,
    enabled INTEGER NOT NULL DEFAULT 0,
    recovery_json TEXT NOT NULL DEFAULT '[]',
    epoch INTEGER NOT NULL DEFAULT 0,
    last_step INTEGER NOT NULL DEFAULT 0,
    signin_fails INTEGER NOT NULL DEFAULT 0,
    signin_paused_until INTEGER NOT NULL DEFAULT 0,
    pause_level INTEGER NOT NULL DEFAULT 0,
    inapp_fails INTEGER NOT NULL DEFAULT 0,
    inapp_paused_until INTEGER NOT NULL DEFAULT 0
);
