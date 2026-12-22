-- Who each client is to Stripe, and what their subscription gives. One row per client for real money (live = 1)
-- and one for Stripe's practice area (live = 0). plan is the plan Stripe is paying for; null means none, and the
-- plan in crm_settings is then set by hand. closing_at is when a delete of the client began. Idempotent: the worker also makes this table on first use
-- (ensureBilling), so it may already exist when this runs.
CREATE TABLE IF NOT EXISTS billing (
    client_id TEXT NOT NULL, live INTEGER NOT NULL, customer_id TEXT, checkout_id TEXT,
    subscription_id TEXT, status TEXT, plan TEXT, period_end INTEGER DEFAULT 0, cancel_at INTEGER DEFAULT 0,
    claim TEXT, pending INTEGER DEFAULT 0, updated_at INTEGER DEFAULT 0, closing_at INTEGER DEFAULT 0,
    PRIMARY KEY (client_id, live)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_customer ON billing (customer_id);
