-- Deferred minors of account settings (docs/superpowers/plans/2026-12-09-deferred-minors.md).
-- Idempotent. Made only here, never lazily: a unique index on data that broke it would fail every request.
--
-- One user per email address whatever its case. Both code paths already store addresses in lowercase and
-- users.email is unique; this also covers any future path that would not. Addresses that are missing or
-- blank are left out (a Facebook sign-in can have none).
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email)) WHERE email IS NOT NULL AND email <> '';
-- The hourly limit on photo uploads, reserved in one statement (the worker also makes this table on first use)
CREATE TABLE IF NOT EXISTS avatar_uploads (
    user_id INTEGER PRIMARY KEY,
    window_start INTEGER NOT NULL,
    n INTEGER NOT NULL
);
