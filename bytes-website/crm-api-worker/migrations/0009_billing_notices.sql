-- Emails to BytesFX about payments, waiting to be sent (see "Emails to BytesFX about payments" in src/index.js).
-- Once sent, only the key stays, so the same thing is not told twice. Idempotent: the worker also makes this table
-- on first use (ensureNotices), so it may already exist when this runs.
CREATE TABLE IF NOT EXISTS billing_notices (
    key TEXT PRIMARY KEY, client_id TEXT NOT NULL DEFAULT '', subject TEXT, body TEXT, link TEXT,
    ts INTEGER DEFAULT 0, tries INTEGER DEFAULT 0, next_at INTEGER DEFAULT 0, sent_at INTEGER DEFAULT 0
);
