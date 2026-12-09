-- Account settings PR 2: an admin's request to reset a client's 2FA, which the client approves or declines
-- through a single-use emailed link (docs/superpowers/specs/2026-12-09-account-settings-design.md).
-- The link token is stored only as an HMAC hash. Idempotent: the worker also creates this lazily
-- (ensureAccountSchema), so it may already exist when this runs.
CREATE TABLE IF NOT EXISTS twofa_resets (
    token_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    admin_email TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS twofa_resets_client ON twofa_resets (client_id, created_at);
-- One waiting request per owner of a client: two requests at the same moment cannot leave two live links
CREATE UNIQUE INDEX IF NOT EXISTS twofa_resets_one_pending ON twofa_resets (client_id, user_id) WHERE status = 'pending';
