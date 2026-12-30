// Taking payment through Stripe (src/stripe.js and the /api/billing routes), against a pretend Stripe that
// keeps its own customers, subscriptions and checkout sessions. Nothing here reaches the real one.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const { INFO_VERSION, COUNTRIES, BUYERS, refusal } = await import('../../../public/dashboard/buy-step.js');
const say = console.log;
const ok = (l, c, x = '') => say(c ? 'PASS' : 'FAIL', l, c ? '' : x);
const errors = [];
console.log = console.warn = () => {};
console.error = (...a) => errors.push(a.map(x => x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x)).join(' '));
const now = Date.now(), DAY = 864e5;

// ── The pretend Stripe ───────────────────────────────────────────────────────
const price = (plan, amount, over = {}) => ({
    id: `price_${plan}`, object: 'price', lookup_key: `bytesfx_${plan}_monthly`, unit_amount: amount, currency: 'usd', active: true,
    type: 'recurring', recurring: { interval: 'month', interval_count: 1 }, metadata: { plan }, livemode: true, ...over,
});
const S = { calls: [], fail: null, before: null, gate: null, oldestFirst: false, live: true, customers: 0, subs: new Map(), sessions: new Map(), prices: {}, gone: new Set(), deleted: new Set(), answers: new Map(), schedules: new Map(), invoices: new Map(), mails: [], mailDown: false, mailGate: null, sets: new Map() };
// The settings of Stripe's own page, as they are in the Dashboard. A change of plan is on
S.sets.set('bpc_default', { id: 'bpc_default', object: 'billing_portal.configuration', active: true, is_default: true, metadata: {}, default_return_url: null, business_profile: { headline: 'BytesFX plans', privacy_policy_url: 'https://web.bytesfx.com/privacy-policy.html', terms_of_service_url: null },
    login_page: { enabled: true, url: 'https://billing.stripe.com/p/login/x' }, features: { customer_update: { enabled: true, allowed_updates: ['email', 'address'] }, invoice_history: { enabled: true }, payment_method_update: { enabled: true, payment_method_configuration: null },
        subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none', cancellation_reason: { enabled: true, options: ['too_expensive', 'other'] } }, subscription_pause: { enabled: false },
        subscription_update: { enabled: true, default_allowed_updates: ['price'], proration_behavior: 'always_invoice', products: [{ product: 'prod_1', prices: ['price_pro'] }] } } });
const resetPrices = () => { S.prices = { starter: price('starter', 2900), pro: price('pro', 7900), business: price('business', 14900) }; };
resetPrices();
const sub = (id, customer, plan, status = 'active') => S.subs.set(id, {
    id, object: 'subscription', customer, status, created: S.subs.size + 1, livemode: S.live, cancel_at_period_end: false, cancel_at: null, metadata: {},
    items: { object: 'list', data: [{ id: `si_${id}`, current_period_end: Math.floor((now + 30 * DAY) / 1000), price: S.prices[plan] }] },
});
const J = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Request-Id': 'req_1' } });
const missing = (param) => J({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such thing', param } }, 404);
// As Stripe documents it: the first answer to an idempotency key is kept and sent again, a fault included
globalThis.fetch = async (url, init = {}) => {
    const key = new Headers(init.headers).get('Idempotency-Key');
    if (!key) return answer(url, init);
    if (!S.answers.has(key)) S.answers.set(key, await answer(url, init));
    return S.answers.get(key).clone();
};
const answer = async (url, init) => {
    const u = new URL(String(url)), method = init.method || 'GET', path = u.pathname.replace('/v1', '');
    if (u.host === 'api.resend.com') {
        const m = JSON.parse(init.body);
        if (S.mailGate) await S.mailGate(m);
        if (S.mailDown) return J({ message: 'down' }, 500);
        S.mails.push({ to: m.to.join(), subject: m.subject, html: m.html });
        return J({ id: 'm1' });
    }
    if (u.host !== 'api.stripe.com') throw new Error('no network in tests: ' + url);
    const form = Object.fromEntries(new URLSearchParams(init.body ? String(init.body) : ''));
    const call = { method, path, query: Object.fromEntries(u.searchParams), form, headers: new Headers(init.headers) };
    S.calls.push(call);
    const no = S.refuse?.(call);
    if (no) return J({ error: { type: 'invalid_request_error', code: 'more_permissions_required' } }, no === true ? 403 : no);
    if (S.fail && S.fail(call)) return J({ error: { type: 'api_error', message: 'secret detail someone@example.com' } }, 500);
    if (S.gate) await S.gate(call);
    let m;
    if (method === 'GET' && path === '/prices') {
        const keys = u.searchParams.getAll('lookup_keys[]');
        return J({ object: 'list', data: Object.values(S.prices).filter(p => keys.includes(p.lookup_key) && p.active) });
    }
    if (method === 'GET' && (m = path.match(/^\/prices\/(\w+)$/))) return J(Object.values(S.prices).find(p => p.id === m[1]) || { id: m[1], object: 'price', metadata: {} });
    if (method === 'POST' && path === '/customers') return J({ id: `cus_${++S.customers}`, object: 'customer' });
    if (method === 'GET' && (m = path.match(/^\/customers\/(\w+)$/))) return S.gone.has(m[1]) ? missing('id') : J({ id: m[1], object: 'customer', ...(S.deleted.has(m[1]) && { deleted: true }) });
    // Nothing new can be made for a customer who was deleted
    if (method === 'POST' && ['/checkout/sessions', '/billing_portal/sessions'].includes(path) && [S.gone, S.deleted].some(s => s.has(form.customer))) return missing('customer');
    if (method === 'GET' && path === '/subscriptions') {
        if (S.gone.has(u.searchParams.get('customer'))) return missing('customer');
        const all = u.searchParams.get('status') === 'all';
        const data = [...S.subs.values()].filter(s => s.customer === u.searchParams.get('customer') && (all || s.status !== 'canceled')).map(s => structuredClone(s));
        if (!S.oldestFirst) data.reverse();
        if (S.before) await S.before(call);
        return J({ object: 'list', data, has_more: false });
    }
    if (method === 'DELETE' && (m = path.match(/^\/subscriptions\/(\w+)$/))) {
        const s = S.subs.get(m[1]);
        if (!s || s.status === 'canceled') return missing('id'); // one that has ended can't be ended again
        Object.assign(s, { status: 'canceled', ended_at: Math.floor(Date.now() / 1000), cancellation_details: { reason: 'cancellation_requested' } });
        if (S.lost?.(call)) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); // done, but its answer never came
        return J(s);
    }
    if (method === 'GET' && (m = path.match(/^\/subscriptions\/(\w+)$/))) return S.subs.has(m[1]) ? J(S.subs.get(m[1])) : missing('id');
    if (method === 'POST' && path === '/checkout/sessions') {
        const unknown = Object.keys(form).map(k => k.split('[')[0]).find(k => !PAGE_TAKES.has(k));
        if (unknown) return J({ error: { type: 'invalid_request_error', message: 'not taken', param: unknown } }, 400);
        const id = `cs_${S.sessions.size + 1}`;
        S.sessions.set(id, { id, object: 'checkout.session', created: Math.floor(Date.now() / 1000), status: 'open', customer: form.customer, client_reference_id: form.client_reference_id, metadata: { bytesfx_client_id: form['metadata[bytesfx_client_id]'] }, url: `https://checkout.stripe.com/c/${id}` });
        return J(S.sessions.get(id));
    }
    // For a customer deleted in Stripe it still lists the subscriptions, but not the payment pages. One it never knew has neither
    if (method === 'GET' && path === '/checkout/sessions' && [S.gone, S.deleted].some(s => s.has(u.searchParams.get('customer')))) return missing('customer');
    if (method === 'GET' && path === '/checkout/sessions') return J({ object: 'list', data: [...S.sessions.values()].filter(s => s.customer === u.searchParams.get('customer')), has_more: false });
    if ((m = path.match(/^\/checkout\/sessions\/(\w+)(\/expire)?$/))) {
        const s = S.sessions.get(m[1]);
        if (!s) return missing('session');
        if (m[2]) {
            if (s.status !== 'open') return J({ error: { type: 'invalid_request_error', message: 'not open' } }, 400);
            s.status = 'expired';
        }
        return J(s);
    }
    if (method === 'GET' && path === '/invoices') {
        const unknown = [...u.searchParams.keys()].find(k => !['subscription', 'customer', 'status', 'limit'].includes(k));
        if (unknown) return J({ error: { type: 'invalid_request_error', message: 'not taken', param: unknown } }, 400);
        const q = (k) => u.searchParams.get(k), is = (i, k) => !q(k) || i[k] === q(k);
        const data = [...S.invoices.values()].filter(i => is(i, 'subscription') && is(i, 'customer') && is(i, 'status')).slice(0, Number(q('limit') || 10));
        return J({ object: 'list', data: data.map(({ subscription, ...i }) => i), has_more: false }); // it names its subscription elsewhere
    }
    // The list of bills carries only their first lines
    if (method === 'GET' && (m = path.match(/^\/invoices\/(\w+)\/lines$/))) {
        const i = S.invoices.get(m[1]), q = u.searchParams, all = i?.allLines || i?.lines.data || [], from = all.findIndex(l => l.id === q.get('starting_after')) + 1, data = all.slice(from, from + Number(q.get('limit') || 10));
        return i ? J({ object: 'list', data, has_more: from + data.length < all.length }) : missing('invoice');
    }
    if ((m = path.match(/^\/invoices\/(\w+)(\/void)?$/)) && method === (m[2] ? 'POST' : 'GET')) {
        const i = S.invoices.get(m[1]);
        if (!i) return missing('invoice');
        if (m[2]) {
            if (!UNPAID.includes(i.status) || i.inProgress) return J({ error: { type: 'invalid_request_error', message: 'only open or uncollectible' } }, 400);
            i.status = 'void';
        }
        return J(i);
    }
    // Read apart from the subscription: a key that may not read it answers 403
    if (method === 'GET' && (m = path.match(/^\/subscription_schedules\/(\w+)$/))) return S.schedules.has(m[1]) ? J(S.schedules.get(m[1])) : J({ error: { type: 'invalid_request_error', message: 'no permission' } }, 403);
    if (method === 'GET' && path === '/billing_portal/configurations') return J({ object: 'list', data: [...S.sets.values()].filter(s => s.active || u.searchParams.get('active') !== 'true'), has_more: false });
    if (method === 'POST' && (m = path.match(/^\/billing_portal\/configurations(\/\w+)?$/))) {
        const id = m[1]?.slice(1) || `bpc_${S.setNo = (S.setNo || 0) + 1}`;
        if (m[1]) Object.assign(S.sets.get(id), { active: form.active !== 'false' });
        else S.sets.set(id, { id, active: true, is_default: false, form, metadata: Object.fromEntries(Object.entries(form).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v])) });
        return J(S.sets.get(id));
    }
    if (method === 'POST' && path === '/billing_portal/sessions' && form.configuration && !S.sets.get(form.configuration)?.active) return missing('configuration');
    if (method === 'POST' && path === '/billing_portal/sessions' && S.portal?.(form)) return J({ error: { type: 'invalid_request_error', message: 'not allowed here' } }, 400);
    if (method === 'POST' && path === '/billing_portal/sessions') return J({ id: 'bps_1', url: 'https://billing.stripe.com/p/session/x' });
    return missing('path');
};
// What Stripe takes for a payment page in the version we ask for. It answers 400 to anything else, as it did to
// payment_method_types, which was removed in 2026-09-30.endive
const PAGE_TAKES = new Set(['mode', 'customer', 'client_reference_id', 'metadata', 'line_items', 'subscription_data', 'expires_at', 'adaptive_pricing',
    'allowed_payment_method_types', 'consent_collection', 'custom_text', 'success_url', 'cancel_url']);
// The only ones that Stripe can void
const UNPAID = ['open', 'uncollectible'];
const bill1 = (id, subscription, status = 'open', billing_reason = 'subscription_cycle', over = {}) => { const s = S.subs.get(subscription); S.invoices.set(id, { id, object: 'invoice', customer: s.customer, subscription, status, billing_reason,
    created: Math.floor(Date.now() / 1000) + S.invoices.size, amount_paid: status === 'paid' ? 7900 : 0, status_transitions: { paid_at: null }, lines: { object: 'list', data: [planLine(s.items.data[0].current_period_end, s.items.data[0].price.id, s.items.data[0].id)], has_more: false }, ...over }); };
// What a bill can hold: a month of the plan, the difference after a move, and work that BytesFX added to it
const planLine = (end, id = 'price_pro', item) => ({ amount: 7900, period: { end }, pricing: { price_details: { price: id } }, parent: { type: 'subscription_item_details', subscription_item_details: { proration: false, subscription_item: item } } });
const moveLine = (end, type = 'subscription_item_details', id = 'price_pro', item) => ({ amount: 5000, period: { end }, pricing: { price_details: { price: id } }, parent: { type, [type]: { proration: true, subscription_item: item } } });
const workLine = () => ({ amount: 50000, description: 'Logo design', period: { end: 1 }, parent: { type: 'invoice_item_details', invoice_item_details: { proration: false } } });
const gotPaid = (id, at = Date.now()) => Object.assign(S.invoices.get(id), { status: 'paid', amount_paid: 7900, status_transitions: { paid_at: Math.floor(at / 1000) } });
const made = (method, path) => S.calls.filter(c => c.method === method && c.path === path);
const states = () => JSON.stringify([...S.sessions.values()].map(s => s.status));

// ── The worker's own stores ──────────────────────────────────────────────────
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER);
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT);
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);`);
let onSql = null, onRun = null;
const prep = (sql) => {
    let a = [];
    onSql?.(sql);
    const o = {
        bind: (...x) => { a = x; return o; },
        all: async () => ({ results: db.prepare(sql).all(...a) }),
        first: async () => db.prepare(sql).get(...a) ?? null,
        sql, now: () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
        run: async () => { await onRun?.(sql); return o.now(); },
    };
    return o;
};
const kv = new Map();
let putFails = null;
const KV = {
    get: async k => kv.get(k) ?? null, getWithMetadata: async k => ({ value: kv.get(k) ?? null, metadata: null }),
    put: async (k, v) => { if (putFails && putFails(k)) throw new Error('kv down'); kv.set(k, v); }, delete: async k => { kv.delete(k); },
    list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }),
};
// Made up, and put together here so no scanner takes them for real keys
const LIVE_KEY = ['rk', 'live', 'x'].join('_'), TEST_KEY = ['rk', 'test', 'x'].join('_'), HOOK = 'hook-secret';
const base = {
    DB: { prepare: prep, batch: async s => { // all or nothing, as in D1
        for (const x of s) await onRun?.(x.sql);
        db.exec('BEGIN');
        try { const out = s.map(x => x.now()); db.exec('COMMIT'); return out; } catch (err) { db.exec('ROLLBACK'); throw err; }
    } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    ALLOWED_ORIGINS: 'https://web.bytesfx.com', FRONTEND_DASHBOARD_URL: 'https://web.bytesfx.com/dashboard/',
};
const ON = { ...base, PAYMENTS: 'on', STRIPE_SECRET_KEY: LIVE_KEY, STRIPE_WEBHOOK_SECRET: HOOK };
let env = base;
const ctx = { waitUntil: p => p };

const client = (id, plan = 'free', cfg = {}, trialEnds = 0) => {
    db.prepare('INSERT INTO crm_settings (client_id, default_campaign_mode, auto_approve_campaigns, plan, trial_started_at, trial_ends_at) VALUES (?, ?, 0, ?, ?, ?)').run(id, 'ai', plan, trialEnds ? now - DAY : 0, trialEnds);
    db.prepare('INSERT INTO users (email, created_at) VALUES (?, 0)').run(`o@${id}.com`);
    kv.set(`client:${id}`, JSON.stringify({ mode: 'scripted', showBranding: true, allowedDomains: [`${id}.com`], ...cfg }));
    kv.set(`email_client:o@${id}.com`, id);
};
const planOf = (id) => db.prepare('SELECT plan FROM crm_settings WHERE client_id = ?').get(id)?.plan;
const cfgOf = (id) => JSON.parse(kv.get(`client:${id}`) || 'null');
const row = (id) => { try { return db.prepare('SELECT * FROM billing WHERE client_id = ?').get(id); } catch { return undefined; } };
const userId = (id) => db.prepare('SELECT id FROM users WHERE email = ?').get(`o@${id}.com`)?.id;
const tok = (id) => mod.signJWT(id === 'admin' ? { role: 'admin' } : { role: 'client', clientId: id, userId: userId(id) }, 'x');
const call = async (who, method, path, body) => {
    const headers = { 'Content-Type': 'application/json', ...(who ? { Authorization: 'Bearer ' + await tok(who) } : {}) };
    const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers, body: body && JSON.stringify(body) }), env, ctx);
    return [r.status, await r.json().catch(() => ({}))];
};
// What the page sends once both questions are answered
const ANSWERS = { buyer: 'business', country: 'GB', info: INFO_VERSION };
const buy = (id, plan = 'starter', over = {}) => call(id, 'POST', '/api/billing/checkout', { plan, ...ANSWERS, ...over });
const sign = async (body, { secret = HOOK, t = Math.floor(Date.now() / 1000) } = {}) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return { t, v1: Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`))).toString('hex') };
};
const plain = async (body, how) => { const s = await sign(body, how); return `t=${s.t},v1=${s.v1}`; };
const hook = async (type, object, { header = plain, livemode = S.live } = {}) => {
    const body = JSON.stringify({ id: 'evt_1', object: 'event', type, livemode, data: { object } });
    const r = await mod.__app.fetch(new Request('http://x/api/webhooks/stripe', { method: 'POST', headers: { 'Stripe-Signature': await header(body) }, body }), env, ctx);
    return r.status;
};
const changed = (customer) => hook('customer.subscription.updated', { object: 'subscription', customer });
// A client who has been to the payment page: their Stripe customer is known, and nothing is paid yet
const joined = async (id, ...rest) => { client(id, ...rest); await buy(id); return row(id)?.customer_id; };
const check = async () => mod.__internals.reconcileBilling?.(env);
let st, j;

// ── Off: nothing changes and Stripe is never called ──────────────────────────
client('off1'); client('off2', 'pro');
[st, j] = await buy('off1');
ok('off: buying is refused with a reason', st === 409 && /not available/i.test(j.error || ''), `${st} ${j.error}`);
[st, j] = await call('off1', 'GET', '/api/billing');
ok('off: the billing status says buying is off', st === 200 && j.selling === false && j.manage === false, `${st} ${JSON.stringify(j)}`);
[st] = await call('off1', 'POST', '/api/billing/portal');
ok('off: there is nothing to manage', st === 409, st);
ok('off: a Stripe message is refused', await hook('invoice.paid', { customer: 'cus_x' }) === 503);
[st] = await call('admin', 'POST', '/api/admin/clients/off1/plan', { plan: 'starter' });
ok('off: an admin still changes a plan', st === 200 && planOf('off1') === 'starter', `${st} ${planOf('off1')}`);
[st] = await call('admin', 'DELETE', '/api/admin/clients/off2', { confirm: 'off2' });
ok('off: an admin still deletes a client', st === 200 && !planOf('off2'), st);
await check();
ok('off: Stripe was never called, even by the daily check', S.calls.length === 0 && typeof mod.__internals.reconcileBilling === 'function', S.calls.length);

// ── Who can buy, and when ────────────────────────────────────────────────────
client('gate');
for (const [label, over] of [
    ['a practice key while payments are on', { STRIPE_SECRET_KEY: TEST_KEY }],
    ['a live key while in practice', { PAYMENTS: 'test', STRIPE_TEST_CLIENTS: 'gate' }],
    ['in practice, a client who is not on the list', { PAYMENTS: 'test', STRIPE_SECRET_KEY: TEST_KEY, STRIPE_TEST_CLIENTS: 'someone, else' }],
    ['no webhook secret', { STRIPE_WEBHOOK_SECRET: '' }],
    ['the switch off, with keys', { PAYMENTS: 'off' }],
    ['no switch at all, with keys', { PAYMENTS: undefined }],
    ['a key of an unknown kind', { STRIPE_SECRET_KEY: 'whatever' }],
]) {
    env = { ...ON, ...over };
    [st, j] = await buy('gate');
    ok(`refused: ${label}`, st === 409 && !S.calls.length, `${st} ${j.error}`);
}
env = ON;
[st] = await buy('admin');
ok('refused: an admin has no plan to buy', st === 403, st);
[st] = await buy('');
ok('refused: signed out', st === 401, st);
for (const p of ['free', 'enterprise', 'gold', undefined, '__proto__']) {
    [st, j] = await call('gate', 'POST', '/api/billing/checkout', { ...ANSWERS, plan: p });
    ok(`refused: the plan "${p}"`, st === 400 && j.error === 'Choose a plan.', `${st} ${j.error}`);
}
client('byhand', 'pro');
[st, j] = await buy('byhand', 'business');
ok('refused: a paid plan that BytesFX set by hand', st === 409 && planOf('byhand') === 'pro' && !S.calls.length, `${st} ${j.error}`);

// ── Checkout ─────────────────────────────────────────────────────────────────
[st, j] = await buy('gate', 'pro');
const first = made('POST', '/checkout/sessions')[0], cust = made('POST', '/customers')[0], f = first?.form || {};
ok('buying returns Stripe\'s page', st === 200 && j.url === 'https://checkout.stripe.com/c/cs_1', `${st} ${JSON.stringify(j)}`);
ok('the page sells one monthly subscription to that plan, by card', f.mode === 'subscription' && f['line_items[0][price]'] === 'price_pro' && f['line_items[0][quantity]'] === '1' && f['allowed_payment_method_types[0]'] === 'card' && !('allowed_payment_method_types[1]' in f), JSON.stringify(f));
ok('it belongs to the client who is signed in', f.client_reference_id === 'gate' && f.customer === row('gate')?.customer_id && cust?.form['metadata[client_id]'] === 'gate' && cust.form.email === 'o@gate.com', JSON.stringify(cust?.form));
ok('the terms must be accepted', f['consent_collection[terms_of_service]'] === 'required');
ok('the box they tick says that they pay every month', f['custom_text[terms_of_service_acceptance][message]'] === 'I agree to the [Terms of Service](https://web.bytesfx.com/terms-of-service.html), and I understand that I pay $79 today, then $79 every month until I cancel.', f['custom_text[terms_of_service_acceptance][message]']);
for (const at of ['metadata', 'subscription_data[metadata]']) {
    const kept = ['buyer', 'country', 'key_info'].map(k => f[`${at}[${k}]`]).join(), when = Date.parse(f[`${at}[key_info_at]`]);
    ok(`who buys, where, and what they were shown is kept in ${at}`, kept === `business,GB,${INFO_VERSION}` && Math.abs(Date.now() - when) < 60000, `${kept} ${f[`${at}[key_info_at]`]}`);
}
ok('and nothing else is sent', Object.keys(f).length === 22, Object.keys(f).join(' '));
const lasts = Number(f.expires_at) - Date.now() / 1000;
ok('the page closes by itself after about half an hour, and over the 30 minutes Stripe asks for', lasts > 31 * 60 && lasts < 40 * 60, f.expires_at);
ok('prices stay in dollars', f['adaptive_pricing[enabled]'] === 'false', JSON.stringify(f));
ok('the subscription is marked as ours', f['subscription_data[metadata][bytesfx_client_id]'] === 'gate');
ok('both ways back lead to the dashboard', [f.success_url, f.cancel_url].every(u => u?.startsWith('https://web.bytesfx.com/dashboard/?billing=')), f.success_url);
ok('the key and a fixed API version are sent', first?.headers.get('Authorization') === `Bearer ${LIVE_KEY}` && /^\d{4}-\d\d-\d\d\.\w+$/.test(first.headers.get('Stripe-Version') || ''));
ok('nothing is switched on before payment', !!first && planOf('gate') === 'free' && cfgOf('gate').mode === 'scripted');
[st, j] = await buy('gate', 'starter');
ok('a second try closes the first page, so nobody pays twice', st === 200 && states() === '["expired","open"]', states());
ok('and uses the same Stripe customer', made('POST', '/customers').length === 1);
// Both have closed the last page and are looking at the price before either makes a new one
let atPrice = 0, both;
const bothThere = new Promise(r => { both = r; });
S.gate = async (c) => { if (c.path === '/prices') { if (++atPrice === 2) both(); await bothThere; } };
const two = await Promise.all([buy('gate'), buy('gate')]);
S.gate = null;
ok('two tabs at once leave one page open', two.map(t => t[0]).sort().join() === '200,409' && [...S.sessions.values()].filter(s => s.status === 'open').length === 1, `${two.map(t => t[0])} ${states()}`);

// ── The two questions, and the key information ───────────────────────────────
// 'gate' has been to Stripe's page, so a refusal that came too late would ask Stripe something
S.calls.length = 0;
for (const [label, over, status, says] of [
    ['a page from before the questions, which sends the plan alone', { buyer: undefined, country: undefined, info: undefined }, 409, /^This page has changed since you opened it\. Reload it, or try again in a few minutes\.$/],
    ['an older version of the text', { info: '2026-01-01' }, 409, /Reload it/], ['no version', { info: undefined }, 409, /Reload it/], ['an odd version', { info: [INFO_VERSION] }, 409, /Reload it/],
    ['no buyer', { buyer: '' }, 400, /^Answer both questions first\.$/], ['an unknown buyer', { buyer: '__proto__' }, 400, /both questions/], ['a list for a buyer', { buyer: ['private'], country: 'FR' }, 400, /both questions/],
    ['no country', { country: undefined }, 400, /both questions/], ['an unknown country', { country: 'ZZ' }, 400, /both questions/], ['a country in small letters', { buyer: 'private', country: 'fr' }, 400, /both questions/],
]) {
    [st, j] = await buy('gate', 'pro', over);
    ok(`refused before Stripe is asked: ${label}`, st === status && says.test(j.error || '') && !S.calls.length, `${st} ${j.error} ${S.calls.length}`);
}
const closed = [], open = [];
for (const country of COUNTRIES) for (const buyer of BUYERS) (refusal(buyer, country) ? closed : open).push([buyer, country]);
const wrong = [];
for (const [buyer, country] of closed) {
    [st, j] = await buy('gate', 'starter', { buyer, country });
    if (st !== 403 || j.error !== refusal(buyer, country) || S.calls.length) wrong.push(`${buyer} ${country} ${st} ${j.error}`);
}
ok('refused before Stripe is asked: a private buyer in the EU, Norway, Iceland and Liechtenstein, and anybody where we can\'t sell', closed.length === 27 + 7 + 4 + 6 * 2 && !wrong.length, `${closed.length} ${wrong.join('; ')}`);
env = { ...ON, PAYMENTS: 'off' };
[st, j] = await buy('gate', 'pro', { info: undefined });
ok('while nothing is sold, that is what every page is told', st === 409 && /not available/.test(j.error || ''), `${st} ${j.error}`);
env = ON;
client('many'); let tries = 0;
while (tries < 30 && (await buy('many'))[0] === 200) tries++;
S.calls.length = 0;
ok('20 payment pages in 10 minutes, and no more', tries === 20 && (await buy('many'))[0] === 429 && !S.calls.length, tries);
client('ask'); S.calls.length = 0;
[st] = await buy('ask', 'starter', { buyer: 'private', country: 'US' });
const mine = made('POST', '/checkout/sessions')[0]?.form || {};
ok('a private buyer elsewhere gets a page, and both answers are kept', st === 200 && mine['subscription_data[metadata][buyer]'] === 'private' && mine['subscription_data[metadata][country]'] === 'US', st);
[st] = await buy('ask', 'starter', { country: 'FR' });
ok('so does a business in the EU', st === 200 && made('POST', '/checkout/sessions')[1]?.form['metadata[country]'] === 'FR', st);

client('px');
for (const [label, over] of [
    ['another amount', { unit_amount: 100 }], ['another currency', { currency: 'gbp' }], ['a yearly period', { recurring: { interval: 'year', interval_count: 1 } }],
    ['a 3-month period', { recurring: { interval: 'month', interval_count: 3 } }], ['no plan named on it', { metadata: {} }], ['another plan named on it', { metadata: { plan: 'business' } }],
    ['the switch-off mark', { active: false }],
]) {
    S.prices.starter = price('starter', 2900, over);
    const n = S.sessions.size, e = errors.length;
    [st, j] = await buy('px');
    ok(`a Stripe price with ${label} stops the sale and raises an alert`, st === 503 && S.sessions.size === n && errors.length > e, `${st} ${j.error}`);
}
resetPrices();
let e0 = errors.length;
S.fail = c => c.path === '/checkout/sessions';
[st, j] = await buy('px');
S.fail = null;
ok('Stripe being down is a plain message to the client', st === 502 && !/secret detail/.test(j.error), `${st} ${j.error}`);
ok('and the log carries no detail Stripe sent', errors.length > e0 && !errors.slice(e0).join().includes('someone@example.com'), errors.slice(e0).join());

// ── Stripe's messages ────────────────────────────────────────────────────────
const c1 = await joined('paid', 'free', { mode: 'ai' }, now + 5 * DAY);
sub('sub_1', c1, 'starter');
for (const [label, header] of [
    ['no signature', async () => ''],
    ['a wrong signature', b => plain(b, { secret: 'other' })],
    ['an old signature', b => plain(b, { t: Math.floor(Date.now() / 1000) - 600 })],
    ['a signature for another body', () => plain('{}')],
    ['only a v0 signature', async b => (await plain(b)).replace('v1=', 'v0=')],
    ['a nonsense signature', async () => 't=x,v1=zz'],
]) ok(`a message with ${label} is refused`, await hook('invoice.paid', { customer: c1 }, { header }) === 400 && planOf('paid') === 'free');
env = { ...ON, STRIPE_WEBHOOK_SECRET: '' };
ok('with no webhook secret, every message is refused', await hook('invoice.paid', { customer: c1 }) === 503 && planOf('paid') === 'free');
env = ON;
S.calls.length = 0;
ok('a practice message changes nothing while payments are live', await hook('invoice.paid', { customer: c1 }, { livemode: false }) === 200 && planOf('paid') === 'free' && !S.calls.length, planOf('paid'));
ok('a message about something else is ignored', await hook('payout.paid', { customer: c1 }) === 200 && planOf('paid') === 'free' && !S.calls.length);
ok('a customer who is not a client is ignored', await hook('invoice.paid', { customer: 'cus_agency' }) === 200 && !S.calls.length);
const rolled = async (b) => { const s = await sign(b); return `t=${s.t},v1=${'0'.repeat(64)},v1=${s.v1},v0=abc`; };
ok('a payment switches the plan on (and a second signature counts, for a secret being replaced)', await hook('invoice.paid', { customer: c1 }, { header: rolled }) === 200 && planOf('paid') === 'starter', planOf('paid'));
ok('paying ends the trial', db.prepare("SELECT trial_ends_at t FROM crm_settings WHERE client_id = 'paid'").get().t < Date.now());
const h = row('paid') && db.prepare("SELECT * FROM settings_history WHERE client_id = 'paid' AND field = 'plan'").get();
ok('the change is in the history as made by Stripe', h?.actor === 'automatic' && h.source === 'Stripe payment' && h.new_value === '"starter"', JSON.stringify(h));
[st, j] = await call('paid', 'GET', '/api/billing');
ok('the client can see their subscription, and no Stripe ids', j.plan === 'starter' && j.status === 'active' && j.subscribed === true && j.manage === true && j.periodEnd > now && !/cus_|sub_/.test(JSON.stringify(j)), JSON.stringify(j));

kv.set('client:paid', JSON.stringify({ ...cfgOf('paid'), mode: 'scripted' }));
await hook('invoice.paid', { customer: c1 });
ok('a renewal keeps the mode an admin chose', planOf('paid') === 'starter' && cfgOf('paid').mode === 'scripted', cfgOf('paid').mode);
[st, j] = await buy('paid', 'pro');
ok('a subscriber cannot buy a second subscription', st === 409 && j.manage === true, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('paid', 'POST', '/api/billing/portal');
const portal = made('POST', '/billing_portal/sessions').at(-1);
ok('Manage billing opens their own page', st === 200 && j.url.startsWith('https://billing.stripe.com/') && portal?.form.customer === c1 && portal.form.return_url === 'https://web.bytesfx.com/dashboard/?billing=back', `${st} ${JSON.stringify(portal?.form)}`);
env = { ...ON, PAYMENTS: 'off' };
[st] = await call('paid', 'POST', '/api/billing/portal');
ok('and still does with new payments switched off', st === 200, st);
S.subs.get('sub_1').items.data[0].price = S.prices.business;
await changed(c1);
ok('as do changes to their subscription', planOf('paid') === 'business' && cfgOf('paid').mode === 'ai_plus', planOf('paid'));
env = ON;

// ── Failed payments, moving down, ending ─────────────────────────────────────
const s1 = S.subs.get('sub_1');
kv.set('client:paid', JSON.stringify({ ...cfgOf('paid'), widgetName: 'Zed', showBranding: false, allowedDomains: Array.from({ length: 12 }, (_, i) => `d${i}.com`) }));
s1.status = 'past_due';
await hook('invoice.payment_failed', { customer: c1 });
ok('a failed payment keeps the plan and its settings while Stripe retries', planOf('paid') === 'business' && cfgOf('paid').widgetName === 'Zed' && cfgOf('paid').allowedDomains.length === 12);
[, j] = await call('paid', 'GET', '/api/billing');
ok('and the client can see it failed', j.status === 'past_due' && j.subscribed === true, JSON.stringify(j));
s1.status = 'active'; s1.items.data[0].price = S.prices.pro;
await changed(c1);
ok('moving down fits the settings to the smaller plan', planOf('paid') === 'pro' && !cfgOf('paid').widgetName && cfgOf('paid').allowedDomains.length === 10, JSON.stringify(cfgOf('paid')));
s1.status = 'past_due'; s1.items.data[0].price = S.prices.business;
await changed(c1);
ok('moving up is not switched on while its payment is overdue', planOf('paid') === 'pro', planOf('paid'));
s1.status = 'active';
await changed(c1);
ok('and is once paid', planOf('paid') === 'business', planOf('paid'));
s1.items.data[0].price = price('mystery', 1, { metadata: {} });
e0 = errors.length;
await changed(c1);
ok('a price that names no plan changes nothing and raises an alert', planOf('paid') === 'business' && errors.length > e0);
s1.items.data[0].price = S.prices.business; s1.status = 'canceled';
await hook('customer.subscription.deleted', { customer: c1 });
ok('the end of a subscription moves the client to Free', planOf('paid') === 'free' && cfgOf('paid').mode === 'scripted' && cfgOf('paid').allowedDomains.length === 1, `${planOf('paid')} ${cfgOf('paid').mode}`);
[, j] = await call('paid', 'GET', '/api/billing');
ok('and they can buy again', j.subscribed === false && j.selling === true, JSON.stringify(j));
sub('sub_2', c1, 'starter');
await changed(c1);
ok('buying again switches the new plan on', planOf('paid') === 'starter');
await hook('customer.subscription.deleted', { id: 'sub_1', customer: c1 });
ok('a late message about the old subscription does not switch it off', planOf('paid') === 'starter', planOf('paid'));
for (const s of ['unpaid', 'paused']) {
    S.subs.get('sub_2').status = 'active'; await changed(c1);
    S.subs.get('sub_2').status = s; await changed(c1);
    [st] = await buy('paid');
    ok(`"${s}" gives no paid plan, and still counts as a subscription`, planOf('paid') === 'free' && st === 409, `${planOf('paid')} ${st}`);
}
const cInc = await joined('inc');
sub('sub_inc', cInc, 'pro', 'incomplete');
ok('an unfinished first payment switches nothing on', await changed(cInc) === 200 && planOf('inc') === 'free');

// ── Faults never take a plan away, and are tried again ───────────────────────
const c2 = await joined('fault');
sub('sub_f', c2, 'pro');
await changed(c2);
S.fail = c => c.path === '/subscriptions';
ok('Stripe being down asks for the message again', await changed(c2) === 500 && planOf('fault') === 'pro');
S.fail = null;
const sf = S.subs.get('sub_f');
S.subs.delete('sub_f'); e0 = errors.length;
await changed(c2);
ok('an empty answer changes nothing and raises an alert', planOf('fault') === 'pro' && errors.length > e0, planOf('fault'));
S.subs.set('sub_f', sf);
sf.items.data[0].price = S.prices.business; putFails = k => k === 'client:fault';
st = await changed(c2);
putFails = null;
ok('a fault between the plan and the chatbot asks for the message again', st === 500 && cfgOf('fault').mode === 'ai', `${st} ${cfgOf('fault').mode}`);
await changed(c2);
ok('and the next message finishes the job', planOf('fault') === 'business' && cfgOf('fault').mode === 'ai_plus', `${planOf('fault')} ${cfgOf('fault').mode}`);
// One reader is held with "active" in its hands while another reads the cancellation and finishes
let release, held;
const waiting = new Promise(r => { release = r; }), reached = new Promise(r => { held = r; });
S.before = async () => { S.before = null; held(); await waiting; };
const slow = changed(c2);
await Promise.race([reached, slow]);
sf.status = 'canceled';
S.before = null;
await changed(c2);
release();
await slow;
ok('a slow reader does not undo a newer one', planOf('fault') === 'free', planOf('fault'));
// The same with no change of plan, which nothing later would put right: an overdue payment, then paid
const cLate = await joined('late');
sub('sub_l', cLate, 'pro');
await changed(cLate);
S.subs.get('sub_l').status = 'past_due';
let release2, held2;
const waiting2 = new Promise(r => { release2 = r; }), reached2 = new Promise(r => { held2 = r; });
S.before = async () => { S.before = null; held2(); await waiting2; };
const slow2 = changed(cLate);
await Promise.race([reached2, slow2]);
S.subs.get('sub_l').status = 'active';
await changed(cLate);
release2();
await slow2;
ok('nor say a payment is still overdue', row('late').status === 'active', row('late').status);
// Two subscriptions at once should not happen. If they do, the newest counts and somebody is told
sub('sub_l2', cLate, 'business');
S.oldestFirst = true; e0 = errors.length;
await changed(cLate);
S.oldestFirst = false;
ok('of two subscriptions the newest counts, and an alert is raised', planOf('late') === 'business' && errors.length > e0, planOf('late'));
// Deleted by an admin while a message is being handled
S.subs.get('sub_l').status = 'canceled'; S.subs.get('sub_l2').items.data[0].price = S.prices.pro;
onSql = (sql) => { if (/^UPDATE billing SET subscription_id/.test(sql)) { onSql = null; db.exec("DELETE FROM crm_settings WHERE client_id = 'late'"); } };
await changed(cLate);
onSql = null;
ok('a client deleted meanwhile is not made again', planOf('late') === undefined, planOf('late'));
db.exec("DELETE FROM billing WHERE client_id = 'late'");

// ── The daily check ──────────────────────────────────────────────────────────
const c3 = await joined('missed');
sub('sub_m', c3, 'starter');
await call('admin', 'POST', '/api/admin/clients/fault/plan', { plan: 'enterprise' });
await check();
ok('the daily check switches on a payment whose message was lost', planOf('missed') === 'starter', planOf('missed'));
ok('it leaves alone a plan set by hand after a subscription ended', planOf('fault') === 'enterprise', planOf('fault'));
ok('and one that never had a subscription', planOf('byhand') === 'pro');
S.fail = () => true;
await check();
S.fail = null;
ok('Stripe being down takes no plan away', planOf('missed') === 'starter');

// Clients whose own lookup always fails come first in line, as they are never brought up to date
for (const id of ['lost1', 'lost2', 'lost3']) { S.gone.add(await joined(id)); db.prepare('UPDATE billing SET updated_at = 0 WHERE client_id = ?').run(id); }
const cBehind = await joined('behind');
sub('sub_b', cBehind, 'pro');
await check();
ok('clients Stripe does not know do not stop the check for the rest', planOf('behind') === 'pro', planOf('behind'));
S.fail = c => c.path === '/subscriptions'; S.calls.length = 0;
await check();
S.fail = null;
ok('but it gives up early when Stripe itself is down', S.calls.length === 3, S.calls.length);

// ── A first purchase, as Stripe sends it: four messages at once ──────────────
const cAll = await joined('burst', 'free', {}, now + 5 * DAY);
sub('sub_all', cAll, 'pro');
const burst = await Promise.all([
    hook('checkout.session.completed', { customer: cAll, client_reference_id: 'burst' }), hook('customer.subscription.created', { customer: cAll }),
    hook('customer.subscription.updated', { customer: cAll }), hook('invoice.paid', { customer: cAll }),
]);
ok('all four are accepted and leave the plan on, finished', burst.join() === '200,200,200,200' && planOf('burst') === 'pro' && cfgOf('burst').mode === 'ai' && row('burst').pending === 0, `${burst} ${planOf('burst')} ${row('burst')?.pending}`);

// ── Admins ───────────────────────────────────────────────────────────────────
[st, j] = await call('admin', 'POST', '/api/admin/clients/missed/plan', { plan: 'pro' });
ok('an admin cannot change the plan of a paying client, and is told where to', st === 409 && planOf('missed') === 'starter' && j.error.includes('https://dashboard.stripe.com/subscriptions/sub_m'), `${st} ${j.error}`);
[st] = await call('admin', 'POST', '/api/admin/clients/missed/plan', { plan: 'starter' });
ok('saving the same plan is fine', st === 200, st);
db.exec("INSERT INTO chat_logs (client_id, user_message, timestamp) VALUES ('missed','hi',1)");
const erase = () => call('admin', 'DELETE', '/api/admin/clients/missed', { confirm: 'missed' });
const whole = () => planOf('missed') === 'starter' && !!cfgOf('missed') && db.prepare("SELECT COUNT(*) n FROM chat_logs WHERE client_id = 'missed'").get().n === 1;
S.fail = c => c.method === 'DELETE';
[st, j] = await erase();
S.fail = null;
ok('if the subscription cannot be cancelled, nothing is deleted', st === 502 && whole() && /nothing was deleted/i.test(j.error), `${st} ${j.error}`);
env = base;
[st] = await erase();
ok('nor if the keys are gone', st === 502 && whole(), st);
env = ON;
S.sessions.set('cs_open', { id: 'cs_open', status: 'open' });
if (row('missed')) db.exec("UPDATE billing SET checkout_id = 'cs_open' WHERE client_id = 'missed'");
[st] = await erase();
ok('deleting a client cancels their subscription and closes an open payment page', st === 200 && S.subs.get('sub_m').status === 'canceled' && S.sessions.get('cs_open').status === 'expired' && !planOf('missed') && !row('missed'), `${st} ${S.subs.get('sub_m').status}`);
await hook('customer.subscription.deleted', { customer: c3 });
ok('a late message does not bring them back', !planOf('missed') && !kv.has('client:missed'));

// The bills of a plan go with the client. Bills for other work, and those made by hand, stay
const owing = async (id) => { const c = await joined(id); sub(`sub_${id}`, c, 'starter'); await changed(c); S.subs.get(`sub_${id}`).status = 'past_due'; await changed(c); bill1(`in_${id}`, `sub_${id}`); return c; };
const billOf = (id) => S.invoices.get(`in_${id}`).status, wipe = (id) => call('admin', 'DELETE', `/api/admin/clients/${id}`, { confirm: id });
const cOwes = await owing('owes');
bill1('in_byhand', 'sub_owes', 'open', 'manual');
S.subs.set('sub_work', { id: 'sub_work', customer: cOwes, status: 'canceled', created: 1, metadata: {}, items: { data: [{ id: 'si_w', price: { id: 'price_w', metadata: {} } }] } });
bill1('in_work', 'sub_work');
S.fail = c => c.path.endsWith('/void');
[st, j] = await wipe('owes');
ok('if a plan bill can\'t be cancelled, nothing is deleted', st === 502 && planOf('owes') === 'starter' && !!cfgOf('owes') && /nothing was deleted/i.test(j.error), `${st} ${j.error}`);
S.fail = c => c.path === '/invoices';
[st] = await wipe('owes');
ok('nor if the bills can\'t be read', st === 502 && planOf('owes') === 'starter' && !!cfgOf('owes'), st);
S.fail = null;
[st, j] = await wipe('owes');
ok('a deleted client is left no plan bill to pay, and other bills stay', st === 200 && !planOf('owes') && billOf('owes') === 'void' && S.invoices.get('in_byhand').status === 'open' && S.invoices.get('in_work').status === 'open', `${st} ${[...S.invoices.values()].map(i => i.id + i.status)}`);
S.deleted.add(await owing('owesgone'));
S.fail = c => c.path.endsWith('/void');
[st, j] = await wipe('owesgone');
S.fail = null;
ok('a bill that Stripe won\'t cancel for a customer who was deleted there does not keep the client', st === 200 && !planOf('owesgone') && !row('owesgone'), `${st} ${j.error}`);
const goneList = await owing('owesgone2'); S.deleted.add(goneList);
let lists = 0;
S.fail = c => c.path === '/subscriptions' && ++lists > 1; // the first look, which cancels what is left, works
[st, j] = await wipe('owesgone2');
S.fail = null;
ok('nor does a list of subscriptions that Stripe won\'t give for them', lists > 1 && st === 200 && !planOf('owesgone2') && !row('owesgone2'), `${lists} ${st} ${j.error}`);
ok('BytesFX is told to look at it', db.prepare("SELECT body FROM billing_notices WHERE key LIKE '%bill%' AND body LIKE '%deleted%'").all().length === 2);

// A payment page nobody has paid yet, and the live key gone: it can't be closed, so the client stays
const cOpen = await joined('openpage');
for (const [label, e] of [['no key', base], ['a practice key', { ...ON, PAYMENTS: 'test', STRIPE_SECRET_KEY: TEST_KEY }]]) {
    env = e;
    [st] = await call('admin', 'DELETE', '/api/admin/clients/openpage', { confirm: 'openpage' });
    ok(`with ${label}, a client who has been to the payment page is not deleted`, st === 502 && planOf('openpage') === 'free' && !!cfgOf('openpage'), st);
}
env = ON;
S.fail = c => c.path === '/subscriptions';
[st] = await call('admin', 'DELETE', '/api/admin/clients/openpage', { confirm: 'openpage' });
S.fail = null;
sub('sub_o', cOpen, 'starter');
await changed(cOpen);
ok('after a delete that was refused, their payments count again', st === 502 && planOf('openpage') === 'starter', `${st} ${planOf('openpage')}`);
// Their customer was deleted in Stripe: its subscriptions end there, but a payment page stays open
S.deleted.add(await joined('nocust1'));
[st, j] = await call('admin', 'POST', '/api/admin/clients/nocust1/plan', { plan: 'pro' });
ok('a client whose customer was deleted in Stripe can be given a plan by hand', st === 200 && planOf('nocust1') === 'pro', `${st} ${j.error}`);
const cGone = await joined('nocust2'), goneRow = row('nocust2');
S.deleted.add(cGone);
[st, j] = await call('admin', 'DELETE', '/api/admin/clients/nocust2', { confirm: 'nocust2' });
ok('and can be deleted, with their payment page closed', st === 200 && planOf('nocust2') === undefined && !row('nocust2') && S.sessions.get(goneRow.checkout_id)?.status === 'expired', `${st} ${j.error}`);
const cUnknown = await joined('nocust3');
S.gone.add(cUnknown);
[st, j] = await call('admin', 'DELETE', '/api/admin/clients/nocust3', { confirm: 'nocust3' });
S.gone.delete(cUnknown);
ok('one Stripe says it never knew is kept: the key may be for another account', st === 502 && planOf('nocust3') === 'free' && !!cfgOf('nocust3'), st);
S.deleted.add(cUnknown);
S.fail = c => c.method === 'GET' && c.path === '/checkout/sessions';
[st] = await call('admin', 'DELETE', '/api/admin/clients/nocust3', { confirm: 'nocust3' });
S.fail = null;
ok('and so is one whose payment pages could not be read', st === 502 && planOf('nocust3') === 'free' && !!cfgOf('nocust3'), st);
// Deleting a customer in Stripe ends their subscription. This is the moment after, before we hear of it
const removed = async (id, plan) => { const c = await joined(id); sub(`sub_${id}`, c, plan); await changed(c); S.subs.get(`sub_${id}`).status = 'canceled'; S.deleted.add(c); return c; };
const cBack = await removed('nocust4', 'pro');
[st, j] = await buy('nocust4');
ok('a client whose customer was deleted in Stripe can buy again, as a new customer', st === 200 && !!j.url && planOf('nocust4') === 'free' && !!row('nocust4').customer_id && row('nocust4').customer_id !== cBack, `${st} ${j.error} ${planOf('nocust4')}`);
sub('sub_new4', row('nocust4').customer_id, 'starter');
await changed(row('nocust4').customer_id);
ok('and gets the plan they pay for', planOf('nocust4') === 'starter' && row('nocust4').subscription_id === 'sub_new4', planOf('nocust4'));
await changed(cBack);
ok('a late message about the old customer changes nothing', planOf('nocust4') === 'starter' && row('nocust4').subscription_id === 'sub_new4', planOf('nocust4'));
await removed('nocust5', 'pro');
const page5 = row('nocust5').checkout_id;
[st, j] = await call('nocust5', 'POST', '/api/billing/portal', {});
const after5 = (await call('nocust5', 'GET', '/api/billing'))[1];
ok('one who opens Stripe\'s page is told there is nothing to manage, and is moved to Free', st === 409 && /no billing to manage/.test(j.error || '') && planOf('nocust5') === 'free', `${st} ${j.error} ${planOf('nocust5')}`);
ok('their page then offers the plans, not Stripe\'s page', after5.canBuy === true && after5.manage === false, JSON.stringify(after5));
ok('and their old payment page is closed', S.sessions.get(page5)?.status === 'expired', S.sessions.get(page5)?.status);
const cTabs = await removed('nocust6', 'pro');
// Both have heard that the customer is deleted before either takes them off the row
let heard = 0, bothHeard;
const bothKnow = new Promise(r => { bothHeard = r; });
S.gate = async (c) => { if (c.path === `/customers/${cTabs}`) { if (++heard === 2) bothHeard(); await bothKnow; } };
const tabs = await Promise.all([buy('nocust6'), buy('nocust6')]);
S.gate = null;
ok('from two tabs at once, they get one payment page, for the new customer', heard === 2 && tabs.map(t => t[0]).sort().join() === '200,409' && [...S.sessions.values()].filter(s => s.client_reference_id === 'nocust6' && s.status === 'open').length === 1 && row('nocust6').customer_id !== cTabs, JSON.stringify(tabs));
const cKeep = await joined('nocust7');
S.gone.add(cKeep);
const kept7 = [(await buy('nocust7'))[0], (await call('nocust7', 'POST', '/api/billing/portal', {}))[0]];
S.gone.delete(cKeep);
ok('a customer Stripe says it never knew stays on the record', kept7.join() === '502,502' && row('nocust7').customer_id === cKeep, kept7.join());
let crossed = 0;
// A client deleted while they are buying: whatever the timing, no page is left that could be paid
for (const [label, path, before] of [['a first purchase, before their customer is made', '/prices', false], ['a first purchase, as the page is made', '/checkout/sessions', false], ['a later purchase, as the page is made', '/checkout/sessions', true]]) {
    const id = `cross${++crossed}`;
    client(id);
    if (before) await buy(id);
    let go, there;
    const wait = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; });
    S.gate = async (c) => { if (c.path === path && c.method === (path === '/prices' ? 'GET' : 'POST')) { S.gate = null; there(); await wait; } };
    const buying = buy(id);
    await arrived;
    [st] = await call('admin', 'DELETE', `/api/admin/clients/${id}`, { confirm: id });
    go();
    const [bought, answer] = await buying;
    const open = [...S.sessions.values()].filter(x => x.status === 'open' && S.calls.some(c => c.path === '/checkout/sessions' && c.form.client_reference_id === id && c.form.customer === x.customer));
    ok(`deleting a client during ${label}, leaves nothing to pay`, st === 200 && bought !== 200 && !answer.url && !open.length && !row(id) && !planOf(id), `${st} ${bought} open:${open.length} ${JSON.stringify(row(id))}`);
}
// The same, finishing while the delete is half done
{
    client('halfway'); await buy('halfway');
    let go, there, done;
    const wait = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; });
    S.gate = async (c) => { if (c.path === '/checkout/sessions' && c.method === 'POST') { S.gate = null; there(); await wait; } };
    const buying = buy('halfway');
    await arrived;
    onRun = async (sql) => { if (/^DELETE FROM lead_messages/.test(sql)) { onRun = null; go(); done = await buying; } };
    [st] = await call('admin', 'DELETE', '/api/admin/clients/halfway', { confirm: 'halfway' });
    onRun = null;
    ok('nor when the purchase finishes while the delete is half done', st === 200 && done?.[0] === 409 && !done[1].url && [...S.sessions.values()].at(-1).status === 'expired', `${st} ${done?.[0]} ${[...S.sessions.values()].at(-1).status}`);
}
// A message that was already waiting for Stripe's answer when the delete began. Looked at half way: by the end
// the delete has cleared whatever it wrote
{
    const c = await joined('waiting');
    sub('sub_w', c, 'starter');
    const cfg = kv.get('client:waiting');
    let go, there, halfway;
    const wait = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; });
    S.before = async () => { S.before = null; there(); await wait; };
    const message = changed(c);
    await arrived;
    onRun = async (sql) => { if (/^DELETE FROM lead_messages/.test(sql)) { onRun = null; go(); await message; halfway = [planOf('waiting'), kv.get('client:waiting') === cfg]; } };
    [st] = await call('admin', 'DELETE', '/api/admin/clients/waiting', { confirm: 'waiting' });
    onRun = null;
    ok('a message that began before the delete changes nothing during it', st === 200 && halfway?.[0] === 'free' && halfway[1], `${st} ${halfway}`);
}
// Cancelling makes Stripe send its message while the rest of the client is still being deleted
let lookups = -1, sent = null;
onRun = async (sql) => { if (/^DELETE FROM lead_messages/.test(sql)) { onRun = null; S.calls.length = 0; sent = await hook('customer.subscription.deleted', { customer: cAll }); lookups = S.calls.length; } };
[st] = await call('admin', 'DELETE', '/api/admin/clients/burst', { confirm: 'burst' });
onRun = null;
const left = db.prepare("SELECT field, new_value FROM settings_history WHERE client_id = 'burst'").all();
ok('the message about the cancellation changes nothing during a delete, and is asked for again', st === 200 && sent === 503 && lookups === 0 && !kv.has('client:burst') && !planOf('burst') && left.length === 1 && left[0].field === 'client', `${st} ${sent} ${lookups} ${JSON.stringify(left)}`);

// ── One page and one subscription per client ─────────────────────────────────
const part = async (name, run) => {
    try { await run(); } catch (e) { ok(name, false, e.stack.slice(0, 300)); }
    S.gate = S.before = S.fail = onRun = onSql = null; KV.get = realGet; KV.put = realPut; env = ON;
};
const { get: realGet, put: realPut } = KV;
// Holds the first call to Stripe that matches, until go()
const hold = (match) => {
    let go, there, used = false;
    const wait = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; });
    S.gate = async (c) => { if (!used && match(c)) { used = true; there(); await wait; } };
    return { arrived, go };
};
const openFor = (customer) => [...S.sessions.values()].filter(s => s.customer === customer && s.status === 'open');
const setPlan = (id, body) => call('admin', 'POST', `/api/admin/clients/${id}/plan`, body);
// Every plan that was ever saved for a client, in order
const plansSaved = (id) => db.prepare("SELECT new_value v FROM settings_history WHERE client_id = ? AND field = 'plan' ORDER BY id").all(id).map(r => JSON.parse(r.v)).join();
const remove = (id) => call('admin', 'DELETE', `/api/admin/clients/${id}`, { confirm: id });
// The client pays on their open page. Stripe's message is sent apart, with changed()
const pays = (id, plan, subId) => { const c = row(id).customer_id; for (const s of openFor(c)) s.status = 'complete'; sub(subId, c, plan); return c; };

for (const [label, first, match] of [
    ['a client who came back presses twice', false, c => c.path.startsWith('/checkout/sessions') && (c.method === 'GET' || c.path.endsWith('/expire'))],
    ['a new client presses twice', true, c => c.path === '/customers'],
]) await part(label, async () => {
    const id = first ? 'twice1' : 'twice2';
    client(id);
    if (!first) await buy(id);
    const h = hold(match), a = buy(id);
    await h.arrived;
    const b = await buy(id, 'pro');
    h.go();
    const both = [await a, b], open = openFor(row(id).customer_id), given = both.filter(x => x[0] === 200);
    ok(`${label}: one page is open, and it is the one they were given`, open.length === 1 && given.length === 1 && given[0][1].url === open[0].url && row(id).checkout_id === open[0].id, `${both.map(x => x[0])} open:${open.map(s => s.id)}`);
});
await part('bought while the payment is being recorded', async () => {
    client('again'); await buy('again');
    const c = pays('again', 'starter', 'sub_again');
    let goA, goW, thereA, thereW, n = 0;
    const a1 = new Promise(r => { thereA = r; }), w1 = new Promise(r => { thereW = r; }), a2 = new Promise(r => { goA = r; }), w2 = new Promise(r => { goW = r; });
    S.before = async () => { n++; if (n === 1) { thereA(); await a2; } else if (n === 2) { thereW(); await w2; } };
    const press = buy('again'); await a1;
    const message = changed(c); await w1;
    goA();
    [st, j] = await press;
    goW(); await message;
    ok('buying again while the payment is being recorded is refused', st === 409 && j.manage === true && !openFor(c).length && planOf('again') === 'starter', `${st} ${JSON.stringify(j)}`);
});
await part('a forgotten page', async () => {
    const c = await joined('forgot'), stray = (id) => S.sessions.set(id, { id, created: Math.floor(Date.now() / 1000) - 3600, status: 'open', customer: c, url: 'x' });
    stray('cs_stray1');
    [st] = await buy('forgot');
    ok('buying closes every open page Stripe has for the client', st === 200 && openFor(c).length === 1 && S.sessions.get('cs_stray1').status === 'expired', `${st} ${openFor(c).map(s => s.id)}`);
    stray('cs_stray2');
    [st] = await remove('forgot');
    ok('so does deleting them', st === 200 && !openFor(c).length, `${st} ${openFor(c).map(s => s.id)}`);
});
await part('paid by a client who is gone', async () => {
    const c = await joined('ghost'), page = S.sessions.get(row('ghost').checkout_id);
    await remove('ghost');
    page.status = 'complete'; sub('sub_ghost', c, 'pro');
    const paid = () => hook('checkout.session.completed', { ...page, subscription: 'sub_ghost' });
    S.fail = x => x.method === 'DELETE';
    ok('a payment by a deleted client that cannot be cancelled asks for the message again', await paid() === 500 && S.subs.get('sub_ghost').status === 'active');
    S.fail = null; e0 = errors.length;
    ok('a payment by a deleted client is cancelled, and somebody is told', await paid() === 200 && S.subs.get('sub_ghost').status === 'canceled' && errors.slice(e0).join().includes('ghost'), S.subs.get('sub_ghost').status);
    S.calls.length = 0;
    ok('the same message again cancels nothing', await paid() === 200 && !S.calls.some(x => x.method === 'DELETE'));
    sub('sub_agency', 'cus_agency', 'pro');
    await hook('checkout.session.completed', { object: 'checkout.session', customer: 'cus_agency', client_reference_id: 'ghost', metadata: { client_id: 'ghost' }, subscription: 'sub_agency' });
    ok('another customer of the same Stripe account is left alone, whatever reference or client id they carry', S.subs.get('sub_agency').status === 'active');
    client('norow'); sub('sub_norow', 'cus_norow', 'pro'); e0 = errors.length;
    await hook('checkout.session.completed', { object: 'checkout.session', customer: 'cus_norow', client_reference_id: 'norow', metadata: { bytesfx_client_id: 'norow' }, subscription: 'sub_norow' });
    ok('and a client who still exists is not cancelled, only reported', S.subs.get('sub_norow').status === 'active' && errors.length > e0);
});
await part('a fault while the customer is made', async () => {
    client('unlucky');
    S.fail = x => x.path === '/customers';
    const [bad] = await buy('unlucky');
    S.fail = null;
    [st] = await buy('unlucky');
    ok('a fault at Stripe during a first purchase does not block the next try', bad === 502 && st === 200, `${bad} ${st}`);
});

// ── Plans set by hand ────────────────────────────────────────────────────────
await part('set by hand with a page open', async () => {
    const c = await joined('hand1');
    let payable;
    onRun = async (sql) => { if (/^INSERT INTO crm_settings/.test(sql)) { onRun = null; payable = openFor(c).length; } };
    [st] = await setPlan('hand1', { plan: 'business' });
    ok('setting a plan by hand closes an open payment page', st === 200 && planOf('hand1') === 'business' && !openFor(c).length, `${st} ${openFor(c).length}`);
    ok('and closes it before the plan is saved, so it cannot be paid in between', payable === 0, payable);
});
await part('set by hand just after paying', async () => {
    await joined('hand2'); pays('hand2', 'starter', 'sub_hand2');
    [st, j] = await setPlan('hand2', { plan: 'business' });
    ok('a client who paid a moment ago cannot be moved by hand, not even for a moment', st === 409 && planOf('hand2') === 'starter' && plansSaved('hand2') === 'starter' && /pays through Stripe/.test(j.error || ''), `${st} ${planOf('hand2')} ${j.error}`);
});
await part('Free saved again just after a payment', async () => {
    await joined('hand2b'); pays('hand2b', 'starter', 'sub_hand2b');
    [st, j] = await setPlan('hand2b', { plan: 'free' });
    ok('saving Free again for a client who has just paid says that they pay', st === 409 && planOf('hand2b') === 'starter' && /pays through Stripe/.test(j.error || ''), `${st} ${j.error}`);
});
await part('set by hand during a purchase', async () => {
    const c = await joined('hand3'), h = hold(x => x.method === 'POST' && x.path === '/checkout/sessions'), press = buy('hand3');
    await h.arrived;
    [st] = await setPlan('hand3', { plan: 'pro' });
    h.go();
    const [got, answered] = await press;
    ok('a purchase under way when a plan is set by hand gets no page', st === 200 && got === 409 && !answered.url && !openFor(c).length && planOf('hand3') === 'pro', `${st} ${got} ${openFor(c).length}`);
    const d = await joined('hand4');
    let press2;
    onRun = async (sql) => { if (/^INSERT INTO crm_settings/.test(sql)) { onRun = null; press2 = await buy('hand4', 'pro'); } };
    [st] = await setPlan('hand4', { plan: 'business' });
    ok('nor does a page opened just before the plan is saved stay open', st === 200 && press2?.[0] === 200 && !openFor(d).length && planOf('hand4') === 'business', `${st} ${press2?.[0]} ${openFor(d).length}`);
});
await part('set by hand after an unfinished cancellation', async () => {
    for (const [id, during] of [['hand5', ON], ['hand6', base]]) {
        const c = await joined(id); sub(`sub_${id}`, c, 'pro'); await changed(c);
        S.subs.get(`sub_${id}`).status = 'canceled'; putFails = k => k === `client:${id}`;
        const cut = await changed(c); putFails = null;
        env = during;
        [st] = await setPlan(id, { plan: 'enterprise' });
        env = ON;
        await check();
        ok(`a plan set by hand after an unfinished cancellation stays${during === base ? ', also when it was set with no key' : ''}`, cut === 500 && st === 200 && planOf(id) === 'enterprise' && cfgOf(id).mode === 'ai_plus', `${cut} ${st} ${planOf(id)} ${cfgOf(id).mode}`);
    }
});
await part('an unfinished cancellation', async () => {
    const c = await joined('half1'); sub('sub_half1', c, 'pro'); await changed(c);
    S.subs.get('sub_half1').status = 'canceled'; putFails = k => k === 'client:half1';
    const cut = await changed(c); putFails = null;
    await changed(c);
    ok('a cancellation that stopped half-way is finished by the next message', cut === 500 && planOf('half1') === 'free' && cfgOf('half1').mode === 'scripted', `${cut} ${planOf('half1')} ${cfgOf('half1').mode}`);
    // It is being finished by a newer reader than the admin's own look at Stripe
    const d = await joined('half2'); sub('sub_half2', d, 'pro'); await changed(d);
    S.subs.get('sub_half2').status = 'canceled'; putFails = k => k === 'client:half2';
    await changed(d); putFails = null;
    let goAdmin, goMessage, adminThere, messageThere;
    const w1 = new Promise(r => { goAdmin = r; }), a1 = new Promise(r => { adminThere = r; }), w2 = new Promise(r => { goMessage = r; }), a2 = new Promise(r => { messageThere = r; });
    S.before = async () => { S.before = null; adminThere(); await w1; };
    const saving = setPlan('half2', { plan: 'business' }); await a1;
    onRun = async (sql) => { if (/^UPDATE crm_settings/.test(sql)) { onRun = null; messageThere(); await w2; } };
    const message = changed(d); await a2;
    // The message goes on right after the plan is saved, before the admin's second look at Stripe
    S.gate = async () => { if (planOf('half2') === 'business') { S.gate = null; goMessage(); await message; } };
    goAdmin(); [st] = await saving;
    ok('and one still being finished does not undo a plan set by hand meanwhile', st === 200 && planOf('half2') === 'business' && cfgOf('half2').mode === 'ai_plus', `${st} ${planOf('half2')} ${cfgOf('half2').mode}`);
});
await part('an older reader', async () => {
    const c = await joined('hand7'); sub('sub_hand7', c, 'pro'); await changed(c);
    S.subs.get('sub_hand7').status = 'canceled';
    let go, there;
    const wait = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; });
    onRun = async (sql) => { if (/^UPDATE crm_settings/.test(sql)) { onRun = null; there(); await wait; } };
    const message = changed(c); await arrived;
    [st] = await setPlan('hand7', { plan: 'business' });
    go(); const answered = await message; await check();
    ok('a cancellation still being written does not undo a plan set by hand since', st === 200 && answered === 200 && planOf('hand7') === 'business' && cfgOf('hand7').mode === 'ai_plus', `${st} ${answered} ${planOf('hand7')} ${cfgOf('hand7').mode}`);
    // The same, held at the chatbot's settings
    const d = await joined('hand8'); sub('sub_hand8', d, 'pro'); await changed(d);
    S.subs.get('sub_hand8').status = 'canceled';
    let go2, there2, held2 = false;
    const wait2 = new Promise(r => { go2 = r; }), arrived2 = new Promise(r => { there2 = r; });
    KV.put = async (k, v) => { if (!held2 && k === 'client:hand8') { held2 = true; there2(); await wait2; } return realPut(k, v); };
    const message2 = changed(d); await arrived2;
    [st] = await setPlan('hand8', { plan: 'business' });
    go2(); await message2;
    ok('nor leave the chatbot on the old plan', st === 200 && planOf('hand8') === 'business' && cfgOf('hand8').mode === 'ai_plus', `${st} ${planOf('hand8')} ${cfgOf('hand8').mode}`);
});
await part('Stripe down', async () => {
    const c = await joined('hand9');
    S.fail = () => true;
    [st, j] = await setPlan('hand9', { plan: 'pro' });
    S.fail = null;
    ok('with Stripe down a plan is not changed by hand, and the admin is told', st === 502 && planOf('hand9') === 'free' && openFor(c).length === 1 && /not changed/.test(j.error || ''), `${st} ${planOf('hand9')} ${j.error}`);
    S.fail = x => x.path.startsWith('/checkout/sessions') && planOf('hand9') === 'pro';
    [st, j] = await setPlan('hand9', { plan: 'pro' });
    S.fail = null;
    ok('if it goes down half-way, the admin is told to save again', st === 502 && planOf('hand9') === 'pro' && /save .*again/i.test(j.error || ''), `${st} ${planOf('hand9')} ${j.error}`);
    [st] = await setPlan('hand9', { plan: 'pro' });
    ok('and saving again works', st === 200, st);
});
await part('trial days', async () => {
    const c = await joined('days1'); sub('sub_days1', c, 'pro'); await changed(c);
    onRun = async (sql) => { if (/^INSERT INTO crm_settings/.test(sql)) { onRun = null; S.subs.get('sub_days1').status = 'canceled'; await changed(c); } };
    [st] = await setPlan('days1', { extendTrialDays: 7 });
    ok('adding trial days during a cancellation leaves no unpaid plan', st === 200 && planOf('days1') === 'free', `${st} ${planOf('days1')}`);
    const d = await joined('days2'); sub('sub_days2', d, 'pro');
    onRun = async (sql) => { if (/^INSERT INTO crm_settings/.test(sql)) { onRun = null; await changed(d); } };
    [st] = await setPlan('days2', { extendTrialDays: 7 });
    ok('nor does it take away a plan paid for meanwhile', st === 200 && planOf('days2') === 'pro' && cfgOf('days2').mode === 'ai', `${st} ${planOf('days2')} ${cfgOf('days2').mode}`);
});

// ── The chatbot of a client who pays ─────────────────────────────────────────
// The first read of a client's settings answers with what was stored before `meanwhile` ran: a payment
// between the read and the save, or a store that is still behind
const oldRead = (id, meanwhile) => { KV.get = async (k) => { if (k !== `client:${id}`) return realGet(k); KV.get = realGet; const v = await realGet(k); await meanwhile(); return v; }; };
await part('the job that ends trials', async () => {
    const c = await joined('job1', 'free', { mode: 'ai' }, now - 1000);
    sub('sub_job1', c, 'pro');
    oldRead('job1', () => changed(c));
    await mod.__internals.handleVerificationCron(env);
    ok('a payment during the job that ends trials keeps the AI chatbot', planOf('job1') === 'pro' && cfgOf('job1').mode === 'ai', `${planOf('job1')} ${cfgOf('job1').mode}`);
    const d = await joined('job2', 'free', { mode: 'ai' }, now - 1000);
    sub('sub_job2', d, 'business');
    KV.put = async (k, v) => { if (k === 'client:job2') { KV.put = realPut; await changed(d); } return realPut(k, v); };
    await mod.__internals.handleVerificationCron(env);
    ok('also when it lands as the job is saving', planOf('job2') === 'business' && cfgOf('job2').mode === 'ai_plus', `${planOf('job2')} ${cfgOf('job2').mode}`);
    // The job has picked its clients; the payment is handled in full before it reads this one's settings
    const e = await joined('job3', 'free', { mode: 'ai' }, now - 1000);
    sub('sub_job3', e, 'pro');
    KV.get = async (k) => { if (k === 'client:job3') { KV.get = realGet; await changed(e); } return realGet(k); };
    await mod.__internals.handleVerificationCron(env);
    KV.get = realGet;
    ok('and when the settings the job reads are already the paid plan\'s', planOf('job3') === 'pro' && cfgOf('job3').mode === 'ai', `${planOf('job3')} ${cfgOf('job3').mode}`);
});
await part('a settings save', async () => {
    const c = await joined('save1'); sub('sub_save1', c, 'pro');
    const written = [];
    oldRead('save1', async () => { await changed(c); KV.put = async (k, v) => { if (k === 'client:save1') written.push(JSON.parse(v).mode); return realPut(k, v); }; });
    [st] = await call('save1', 'POST', '/api/config', { settings: { companyName: 'New name' } });
    KV.put = realPut;
    ok('and the old mode is never written, not even for a moment', written.join() === 'ai', written);
    ok('a payment during a settings save keeps the AI chatbot and the new setting', st === 200 && cfgOf('save1').mode === 'ai' && cfgOf('save1').companyName === 'New name', `${st} ${JSON.stringify(cfgOf('save1'))}`);
    kv.set('client:save1', JSON.stringify({ ...cfgOf('save1'), mode: 'scripted' }));
    await call('save1', 'POST', '/api/config', { settings: { companyName: 'Newer' } });
    await hook('invoice.paid', { customer: c }); await check();
    ok('a mode an admin chose stays through saves, renewals and the daily check', cfgOf('save1').mode === 'scripted' && cfgOf('save1').companyName === 'Newer', cfgOf('save1').mode);
    [, j] = await call('save1', 'GET', '/api/config');
    const told = db.prepare("SELECT COUNT(*) n FROM settings_history WHERE field = 'fittedTo'").get().n;
    ok('the note of which plan the settings were fitted to stays inside', !!cfgOf('save1').fittedTo && !('fittedTo' in j) && told === 0, `${JSON.stringify(j)} ${told}`);
});
await part('put right later', async () => {
    const c = await joined('heal'), before = kv.get('client:heal');
    sub('sub_heal', c, 'business'); await changed(c);
    kv.set('client:heal', before);
    await check();
    ok('settings left on the old plan are put right by the daily check', cfgOf('heal').mode === 'ai_plus', cfgOf('heal').mode);
    // A store that is behind still shows a later message the settings from before the payment
    await call('heal', 'POST', '/api/config', { settings: { companyName: 'Fresh' } });
    KV.get = async (k) => k === 'client:heal' ? before : realGet(k);
    await hook('invoice.paid', { customer: c });
    KV.get = realGet;
    ok('a later message never writes old settings over new ones', cfgOf('heal').companyName === 'Fresh', JSON.stringify(cfgOf('heal')));
    KV.get = async (k) => k === 'client:heal' ? before : realGet(k);
    [st] = await call('admin', 'POST', '/api/config', { clientId: 'heal', settings: { mode: 'scripted' } });
    KV.get = realGet;
    ok('nor is a mode an admin has just chosen changed back', st === 200 && cfgOf('heal').mode === 'scripted', `${st} ${cfgOf('heal').mode}`);
});

// ── A deleted client stays deleted ───────────────────────────────────────────
await part('settings saved during a delete', async () => {
    const lines = (id) => db.prepare('SELECT field FROM settings_history WHERE client_id = ?').all(id).map(r => r.field).join();
    const c = await joined('back1'); sub('sub_back1', c, 'pro');
    const d = await joined('back2', 'free', { mode: 'ai' }, now - 1000);
    for (const id of ['back3', 'back4', 'back6', 'back7', 'back8']) client(id);
    client('back5', 'free', { allowedDomains: ['a.com', 'b.com', 'c.com'] });
    for (const [id, saving, label] of [
        ['back1', () => changed(c), 'a payment message'], ['back2', () => mod.__internals.handleVerificationCron(env), 'the job that ends trials'],
        ['back4', () => call('back4', 'POST', '/api/installations', { allowedDomains: ['back4.com'] }), 'the owner saving their websites'],
        ['back3', () => call('back3', 'POST', '/api/config', { settings: { companyName: 'X' } }), 'the owner\'s own save'],
        ['back5', () => mod.__internals.enforcePlanLimits(env), 'the hourly website check'],
        ['back6', () => call('admin', 'POST', '/api/config', { clientId: 'back6', settings: { companyName: 'X' } }), 'an admin\'s save'],
        ['back7', () => setPlan('back7', { plan: 'pro' }), 'an admin\'s plan change'],
        ['back8', () => call('back8', 'POST', '/api/mail-settings', { provider: 'resend', fromEmail: 'hi@back8.com', apiKey: 'kkkkSECRETKEYkkkk' }), 'the owner saving their email sender'],
    ]) {
        KV.put = async (k, v) => { if (k === `client:${id}` || k === `mail:${id}`) { KV.put = realPut; [st] = await remove(id); } return realPut(k, v); };
        await saving();
        KV.put = realPut;
        ok(`${label} during a delete does not bring the chatbot back`, st === 200 && !kv.has(`client:${id}`) && !kv.has(`mail:${id}`) && !planOf(id) && lines(id) === 'client', `${st} ${kv.get(`client:${id}`)} ${lines(id)}`);
    }
    client('late1');
    onRun = async (sql) => { if (/^INSERT INTO crm_settings/.test(sql)) { onRun = null; await remove('late1'); } };
    [st] = await call('late1', 'POST', '/api/crm-settings', { default_campaign_mode: 'manual' });
    ok('an owner\'s save that lands after the delete does not make the client again', st === 409 && planOf('late1') === undefined && lines('late1') === 'client', `${st} ${planOf('late1')} ${lines('late1')}`);
    client('late2');
    const h = hold(x => x.path === '/customers'), press = buy('late2');
    await h.arrived; await remove('late2');
    const saves = [await setPlan('late2', { extendTrialDays: 7 }), await setPlan('late2', { plan: 'pro' })];
    h.go();
    const [got, answered] = await press;
    ok('nor does an admin\'s, and the purchase under way gets no page', saves.every(x => x[0] === 409 && /deleted/.test(x[1].error || '')) && planOf('late2') === undefined && got === 409 && !answered.url, `${saves.map(x => x[0])} ${planOf('late2')} ${got}`);
    kv.set('client:plain', JSON.stringify({ mode: 'scripted' }));
    [st] = await call('admin', 'POST', '/api/config', { clientId: 'plain', settings: { companyName: 'Plain' } });
    // Deleted long ago, and a chatbot was made for the same id before that was refused
    client('reused'); await remove('reused');
    db.prepare("UPDATE settings_history SET ts = ? WHERE client_id = 'reused'").run(Date.now() - DAY);
    kv.set('client:reused', JSON.stringify({ mode: 'scripted' })); kv.set('mail:reused', '{}');
    [st] = await call('admin', 'POST', '/api/config', { clientId: 'reused', settings: { companyName: 'Again' } });
    ok('an id that was deleted long ago takes no new settings, and what is there stays', st === 409 && !cfgOf('reused')?.companyName && kv.has('client:reused') && kv.has('mail:reused'), `${st} ${kv.get('client:reused')}`);
    [st] = await call('admin', 'POST', '/api/config', { clientId: 'plain', settings: { companyName: 'Plain' } });
    ok('a chatbot with no plan row is still saved', st === 200 && cfgOf('plain')?.companyName === 'Plain', st);
});

// ── Deletes, plan changes and payments that overlap ──────────────────────────
await part('a delete that fails', async () => {
    const c = await joined('stop1'); sub('sub_stop1', c, 'pro'); await changed(c);
    onRun = async (sql) => { if (/^DELETE FROM crm_settings/.test(sql)) throw new Error('db down'); };
    const [cut] = await remove('stop1'); onRun = null;
    [st] = await setPlan('stop1', { plan: 'business' });
    await check();
    ok('after a delete that failed half-way, a plan set by hand stays', cut === 500 && st === 200 && planOf('stop1') === 'business' && cfgOf('stop1').mode === 'ai_plus', `${cut} ${st} ${planOf('stop1')}`);
    const d = await joined('stop2'); sub('sub_stop2', d, 'pro'); await changed(d);
    let h = hold(x => x.method === 'DELETE'), removing = remove('stop2');
    await h.arrived;
    [st, j] = await setPlan('stop2', { plan: 'business' });
    S.subs.delete('sub_stop2'); h.go(); // Stripe refuses the cancellation
    const [refused] = await removing;
    ok('while a client is being deleted their plan is not changed', st === 409 && refused === 502 && planOf('stop2') === 'pro' && /being deleted/.test(j.error || ''), `${st} ${refused} ${planOf('stop2')} ${j.error}`);
    const e = await joined('stop3');
    h = hold(x => x.path === '/subscriptions'); removing = remove('stop3');
    await h.arrived;
    pays('stop3', 'starter', 'sub_stop3');
    const during = await changed(e);
    S.fail = x => x.method === 'DELETE'; h.go(); await removing; S.fail = null;
    const after = await changed(e);
    ok('a payment message during a delete that is then refused is asked for again, and counts', during === 503 && after === 200 && planOf('stop3') === 'starter', `${during} ${after} ${planOf('stop3')}`);
    // Two admins delete the same client, and only the second fails
    const g = await joined('stop4');
    let go, there;
    const wait = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; });
    onRun = async (sql) => { if (/^DELETE FROM lead_messages/.test(sql)) { onRun = null; there(); await wait; } };
    const one = remove('stop4'); await arrived;
    S.fail = x => x.path === '/subscriptions'; const [second] = await remove('stop4'); S.fail = null;
    const [bought] = await buy('stop4');
    go(); const [first] = await one;
    ok('a second delete that fails does not reopen a client the first is still deleting', first === 200 && second === 502 && bought === 409 && !openFor(g).length, `${first} ${second} ${bought} ${openFor(g).length}`);
});
await part('a payment as a plan is saved', async () => {
    // The first payment goes through after the admin's look at Stripe, and its message comes as the plan is saved
    const landing = async (id) => {
        const c = await joined(id); sub(`sub_${id}`, c, 'starter', 'incomplete');
        S.before = async () => { S.before = null; S.subs.get(`sub_${id}`).status = 'active'; };
        onRun = async (sql) => { if (/^INSERT INTO crm_settings/.test(sql)) { onRun = null; await changed(c); } };
    };
    await landing('land1');
    [st] = await setPlan('land1', { plan: 'free' });
    ok('saving the plan a client already has does not undo a payment landing meanwhile', st === 200 && planOf('land1') === 'starter' && plansSaved('land1') === 'starter' && cfgOf('land1').mode === 'ai', `${st} ${planOf('land1')} ${plansSaved('land1')}`);
    await landing('land2');
    [st, j] = await setPlan('land2', { plan: 'business' });
    ok('and setting another says that they pay now, and leaves them on what they pay for', st === 409 && planOf('land2') === 'starter' && /pays through Stripe/.test(j.error || ''), `${st} ${planOf('land2')} ${j.error}`);
});
await part('two readers', async () => {
    const c = await joined('two1'); sub('sub_two1', c, 'pro');
    // Holds the next answer about subscriptions until go()
    const answerHeld = () => { let go, there; const w = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; }); S.before = async () => { S.before = null; there(); await w; }; return { go, arrived }; };
    let a = answerHeld(), message = changed(c); await a.arrived;
    S.fail = x => x.path === '/subscriptions'; const [bad] = await buy('two1'); S.fail = null;
    a.go(); st = await message;
    ok('a message overtaken by a request that then fails still switches the plan on', bad === 502 && st === 200 && planOf('two1') === 'pro', `${bad} ${st} ${planOf('two1')}`);
    // The admin's own look at Stripe is overtaken by the message about the end
    S.subs.get('sub_two1').status = 'canceled';
    a = answerHeld(); const saving = setPlan('two1', { plan: 'enterprise' }); await a.arrived;
    const b = answerHeld(); message = changed(c); await b.arrived;
    a.go(); [st] = await saving; b.go(); await message; await check();
    ok('a plan set by hand while a cancellation is being read stays', st === 200 && planOf('two1') === 'enterprise' && cfgOf('two1').mode === 'ai_plus', `${st} ${planOf('two1')} ${cfgOf('two1').mode}`);
});
await part('a purchase at the speed of the real thing', async () => {
    const c = await joined('slow1', 'free', {}, now + 5 * DAY), sleep = (ms) => new Promise(r => setTimeout(r, ms));
    pays('slow1', 'pro', 'sub_slow1');
    e0 = errors.length;
    S.gate = () => sleep(300); onRun = () => sleep(30);
    const all = [];
    for (let i = 0; i < 6; i++) { all.push(changed(c)); await sleep(60); }
    const [bought] = await buy('slow1');
    const answers = await Promise.all(all);
    ok('messages that overlap while Stripe is slow wait for each other, and all are accepted', answers.every(x => x === 200) && bought === 409 && planOf('slow1') === 'pro' && cfgOf('slow1').mode === 'ai' && row('slow1').pending === 0 && errors.length === e0, `${answers} ${bought} ${planOf('slow1')} ${errors.slice(e0).join().slice(0, 200)}`);
});
await part('paid as the delete ends', async () => {
    const c = await joined('ends1');
    let answered;
    onRun = async (sql) => { if (/^DELETE FROM billing/.test(sql)) { onRun = null; sub('sub_ends1', c, 'pro'); e0 = errors.length; answered = await hook('invoice.paid', { customer: c }); } };
    [st] = await remove('ends1');
    ok('a payment that arrives as the last of a client is deleted is cancelled, and somebody is told', st === 200 && answered === 200 && S.subs.get('sub_ends1').status === 'canceled' && errors.slice(e0).join().includes('ends1'), `${st} ${answered} ${S.subs.get('sub_ends1').status}`);
});
await part('the plan on an admin\'s screen is out of date', async () => {
    const c = await joined('stale1'); sub('sub_stale1', c, 'pro'); await changed(c);
    S.subs.get('sub_stale1').status = 'canceled';
    [st, j] = await setPlan('stale1', { plan: 'pro' });
    ok('saving the plan of a subscription that has just ended does not give it away', st === 409 && planOf('stale1') === 'free' && /has ended/.test(j.error || ''), `${st} ${planOf('stale1')} ${j.error}`);
    [st] = await setPlan('stale1', { plan: 'pro' });
    ok('and saving it again, on purpose, does', st === 200 && planOf('stale1') === 'pro', `${st} ${planOf('stale1')}`);
});
await part('what a refused purchase says', async () => {
    client('says');
    const h = hold(x => x.method === 'POST' && x.path === '/checkout/sessions'), press = buy('says');
    await h.arrived; await setPlan('says', { plan: 'pro' }); h.go();
    [st, j] = await press;
    ok('a purchase stopped by a plan set by hand says so', st === 409 && /looks after your plan/.test(j.error || ''), j.error);
});

// ── What the Plan & billing page is told ─────────────────────────────────────
const bill = async (id, how = '') => (await call(id, 'GET', '/api/billing' + how))[1];
const portalFor = async (id, body) => { S.calls.length = 0; const r = await call(id, 'POST', '/api/billing/portal', body); return [...r, made('POST', '/billing_portal/sessions').map(c => c.form)]; };
const FLOW = 'flow_data[type]', UPD = 'flow_data[subscription_update_confirm]';
await part('who the page is for', async () => {
    client('pg1'); client('pg2', 'free', {}, now + 3 * DAY); client('pg3', 'pro');
    let b = await bill('pg1');
    ok('a Free client can buy', b.show === true && b.canBuy === true && b.byHand === false && b.inTrial === false && b.subscribed === false && b.manage === false, JSON.stringify(b));
    b = await bill('pg2');
    ok('so can one on the trial, and the page is told of it', b.canBuy === true && b.inTrial === true, JSON.stringify(b));
    b = await bill('pg3');
    ok('a client whose plan BytesFX set cannot, and the page is told why', b.show === true && b.canBuy === false && b.byHand === true && b.smaller.length === 0, JSON.stringify(b));
    env = { ...ON, PAYMENTS: 'off' };
    ok('with payments off there is no page', [await bill('pg1'), await bill('pg2'), await bill('pg3')].every(x => x.show === false && x.canBuy === false));
    env = base;
    ok('nor with no key', [await bill('pg1'), await bill('pg3')].every(x => x.show === false && x.canBuy === false));
});
await part('just paid', async () => {
    const c = await joined('pg4');
    ok('a client who left the payment page has nothing to manage', (await bill('pg4')).manage === false && (await bill('pg4')).canBuy === true);
    pays('pg4', 'pro', 'sub_pg4');
    ok('before Stripe\'s message arrives, the page is told what is recorded', (await bill('pg4')).plan === 'free');
    S.fail = () => true;
    [st, j] = await call('pg4', 'GET', '/api/billing?check=1');
    ok('a look at Stripe that fails still answers with what is recorded', st === 200 && j.plan === 'free', st);
    S.fail = null;
    let b = await bill('pg4', '?check=1');
    ok('coming back from paying, Stripe is asked, and the plan is on', b.plan === 'pro' && b.subscribed === true && b.settling === false && b.canBuy === false && b.byHand === false && b.manage === true && planOf('pg4') === 'pro', JSON.stringify(b));
    db.prepare("UPDATE billing SET pending = 1 WHERE client_id = 'pg4'").run();
    ok('a payment whose plan is still being switched on says so', (await bill('pg4')).settling === true);
    db.prepare("UPDATE billing SET pending = 0 WHERE client_id = 'pg4'").run();
    for (let i = 0; i < 40; i++) await bill('pg4', '?check=1');
    S.calls.length = 0;
    [st, j] = await call('pg4', 'GET', '/api/billing?check=1');
    ok('asking Stripe again and again stops, and the answer is still given', st === 200 && j.plan === 'pro' && !S.calls.length, S.calls.length + ' ' + st);
    env = { ...ON, STRIPE_SECRET_KEY: '' };
    b = await bill('pg4');
    ok('with the key gone a subscriber is still shown as one, with nothing to press', b.show === true && b.subscribed === true && b.plan === 'pro' && b.manage === false && b.canBuy === false, JSON.stringify(b));
    // Nobody can finish a change without the key: one that an admin made meanwhile is not called unfinished
    db.prepare("UPDATE crm_settings SET plan = 'business' WHERE client_id = 'pg4'").run();
    ok('nor is it said for ever that their plan is being updated', (await bill('pg4')).settling === false);
    db.prepare("UPDATE crm_settings SET plan = 'pro' WHERE client_id = 'pg4'").run();
    env = ON;
    S.subs.get('sub_pg4').status = 'unpaid'; await changed(c);
    b = await bill('pg4');
    ok('a subscription that is not being paid gives Free, and is not bought twice', b.plan === 'free' && b.status === 'unpaid' && b.subscribed === true && b.canBuy === false && b.manage === true && b.smaller.length === 0, JSON.stringify(b));
    S.subs.get('sub_pg4').status = 'canceled'; await changed(c);
    b = await bill('pg4');
    ok('one that has ended leaves the invoices to look at, and can be bought again', b.subscribed === false && b.canBuy === true && b.manage === true, JSON.stringify(b));
});
await part('a move that is booked', async () => {
    const c = await joined('pg5'); sub('sub_pg5', c, 'business'); await changed(c);
    const s = S.subs.get('sub_pg5'), t = Math.floor(now / 1000), end = t + 30 * 86400;
    ok('with nothing booked the page is told nothing', (await bill('pg5')).next === null);
    const phase = (start, stop, price) => ({ start_date: start, end_date: stop, items: [{ price, quantity: 1 }] });
    s.schedule = 'sub_sched_1';
    S.schedules.set('sub_sched_1', { id: 'sub_sched_1', status: 'active', current_phase: { start_date: t, end_date: end }, phases: [phase(t, end, S.prices.business), phase(end, end + 30 * 86400, S.prices.starter)] });
    await changed(c);
    let b = await bill('pg5');
    ok('a smaller plan booked for the end of the month is shown with its date', b.plan === 'business' && b.next?.plan === 'starter' && b.next.at === end * 1000, JSON.stringify(b.next));
    ok('and the prices are asked for with it', made('GET', '/subscription_schedules/sub_sched_1').at(-1)?.query['expand[]'] === 'phases.items.price');
    S.schedules.get('sub_sched_1').phases[1].items[0].price = 'price_starter'; await changed(c);
    ok('a price Stripe did not spell out is not guessed', JSON.stringify((await bill('pg5')).next) === JSON.stringify({ plan: '', at: end * 1000 }), JSON.stringify((await bill('pg5')).next));
    S.schedules.clear(); s.items.data[0].price = S.prices.pro; e0 = errors.length;
    ok('a key that may not read the booking still follows the plan', await changed(c) === 200 && planOf('pg5') === 'pro' && errors.length > e0, planOf('pg5'));
    b = await bill('pg5');
    ok('and the page is told that something is booked', b.next && b.next.plan === '' && b.next.at === 0, JSON.stringify(b.next));
    s.schedule = null; await changed(c);
    ok('a booking that is taken back is gone from the page', (await bill('pg5')).next === null);
    s.schedule = 'sub_sched_2';
    S.schedules.set('sub_sched_2', { id: 'sub_sched_2', status: 'active', current_phase: { start_date: t, end_date: end }, phases: [phase(t, end, S.prices.pro), phase(end, end + 30 * 86400, S.prices.pro)] });
    await changed(c);
    ok('a next month on the same plan is no move', (await bill('pg5')).next === null, JSON.stringify((await bill('pg5')).next));
});
await part('a booking that is slow to read', async () => {
    const c = await joined('pg10'); sub('sub_pg10', c, 'pro'); await changed(c);
    const s = S.subs.get('sub_pg10');
    s.schedule = 'sub_sched_slow'; s.items.data[0].price = S.prices.starter;
    S.schedules.set('sub_sched_slow', { id: 'sub_sched_slow', current_phase: { start_date: 1, end_date: 2 }, phases: [{ start_date: 2, end_date: 3, items: [{ price: S.prices.pro }] }] });
    const h = hold(x => x.path === '/subscription_schedules/sub_sched_slow'), message = changed(c);
    await h.arrived;
    ok('the plan is already on when the booking is asked for', planOf('pg10') === 'starter' && row('pg10').pending === 0 && cfgOf('pg10').fittedTo === 'starter', planOf('pg10') + ' ' + row('pg10').pending);
    ok('and the page knows that something is booked', JSON.stringify((await bill('pg10')).next) === JSON.stringify({ plan: '', at: 0 }));
    s.schedule = null; await changed(c); // taken back meanwhile
    h.go(); await message;
    ok('an old booking that is read late is not written over newer news', (await bill('pg10')).next === null);
});
await part('between two writes', async () => {
    client('pg11'); const c = await joined('pg12'); pays('pg12', 'pro', 'sub_pg12');
    db.prepare("INSERT INTO billing (client_id, live, customer_id, pending) VALUES ('pg11', 1, 'cus_pg11', 1)").run();
    let b = await bill('pg11');
    ok('nothing is sold while a plan is being switched', b.settling === true && b.canBuy === false, JSON.stringify(b));
    db.prepare("UPDATE crm_settings SET plan = 'pro' WHERE client_id = 'pg11'").run();
    ok('and a plan on its way out is not called BytesFX\'s', (await bill('pg11')).byHand === false);
    // The plan is written, then the run stops
    KV.get = async (k) => { if (k === 'client:pg12' && planOf('pg12') === 'pro') throw new Error('kv down'); return realGet(k); };
    b = await mod.__app.fetch(new Request('http://x/api/billing?check=1', { headers: { Authorization: 'Bearer ' + await tok('pg12') } }), env, ctx).then(r => r.json()).catch(() => ({}));
    KV.get = realGet;
    b = await bill('pg12');
    ok('a run that stops half way leaves a subscriber who is still being switched', b.subscribed === true && b.settling === true && b.byHand === false, JSON.stringify(b));
    db.prepare("UPDATE billing SET pending = 0 WHERE client_id = 'pg12'").run(); db.prepare("UPDATE crm_settings SET plan = 'free' WHERE client_id = 'pg12'").run();
    ok('so does a plan that is not yet the one they pay for', (await bill('pg12')).settling === true);
    await changed(c);
});
await part('what a smaller plan takes away', async () => {
    const all = { mode: 'ai_plus', showBranding: false, widgetName: 'Zed', widgetAvatar: 'https://x/y.png', allowedDomains: Array.from({ length: 12 }, (_, i) => 'd' + i + '.com') };
    const c = await joined('pg6'); sub('sub_pg6', c, 'business'); await changed(c);
    kv.set('client:pg6', JSON.stringify({ ...cfgOf('pg6'), ...all }));
    for (let i = 0; i < 50; i++) db.prepare("INSERT INTO leads (client_id, timestamp) VALUES ('pg6', 1)").run();
    const before = kv.get('client:pg6'), told = (await bill('pg6')).smaller;
    ok('every smaller plan is listed, nearest first', told.map(x => x.plan).join() === 'pro,starter,free', JSON.stringify(told));
    ok('looking changes nothing', kv.get('client:pg6') === before);
    const [pro, starter, free] = told.map(x => x.lost);
    ok('Pro: two websites, the bot\'s own name and look, and the higher message limit', JSON.stringify(pro) === JSON.stringify({ websites: ['d10.com', 'd11.com'], mode: 'ai', branding: true }), JSON.stringify(pro));
    ok('Starter: more websites, and the badge comes back', starter?.websites.length === 9 && starter.badge === true && starter.mode === 'ai' && !starter.aiFollowUps && !starter.leads, JSON.stringify(starter));
    ok('Free: no AI, and no new leads while they have fifty', free?.mode === 'scripted' && free.aiFollowUps === true && JSON.stringify(free.leads) === JSON.stringify({ perDay: 10, contacts: 50, have: 50 }), JSON.stringify(free));
    // The list is right only if it is what the move does
    for (const [plan, lost] of [['pro', pro], ['starter', starter], ['free', free]]) {
        kv.set('client:pg6', before); S.subs.get('sub_pg6').status = 'active'; S.subs.get('sub_pg6').items.data[0].price = S.prices.business; await changed(c);
        kv.set('client:pg6', before);
        if (plan === 'free') S.subs.get('sub_pg6').status = 'canceled'; else S.subs.get('sub_pg6').items.data[0].price = S.prices[plan];
        await changed(c);
        const now = cfgOf('pg6');
        ok('and moving to ' + plan + ' takes exactly that', planOf('pg6') === plan && all.allowedDomains.filter(d => !now.allowedDomains.includes(d)).join() === (lost?.websites || []).join()
            && (now.mode !== 'ai_plus' ? now.mode : undefined) === lost?.mode && !!now.showBranding === !!lost?.badge && !now.widgetName === !!lost?.branding, JSON.stringify(now));
    }
    // Set to ask set questions on a plan with AI: the move puts them on the new plan's best mode
    kv.set('client:pg6', before); S.subs.get('sub_pg6').status = 'active'; S.subs.get('sub_pg6').items.data[0].price = S.prices.pro; await changed(c);
    kv.set('client:pg6', JSON.stringify({ ...cfgOf('pg6'), mode: 'scripted', allowedDomains: ['d0.com'], showBranding: true }));
    const quiet = (await bill('pg6')).smaller;
    ok('a move that switches AI replies on says so', JSON.stringify(quiet[0]) === JSON.stringify({ plan: 'starter', lost: { aiOn: true } }) && !quiet[1].lost.mode && !quiet[1].lost.aiOn, JSON.stringify(quiet));
    S.subs.get('sub_pg6').items.data[0].price = S.prices.starter; await changed(c);
    ok('and it does', cfgOf('pg6').mode === 'ai', cfgOf('pg6').mode);
    const c7 = await joined('pg7'); sub('sub_pg7', c7, 'pro'); await changed(c7);
    ok('a client who uses none of it loses nothing by moving to Starter', JSON.stringify((await bill('pg7')).smaller[0]) === JSON.stringify({ plan: 'starter', lost: {} }), JSON.stringify((await bill('pg7')).smaller[0]));
});
await part('going to Stripe to change plan or cancel', async () => {
    const c = await joined('pg8'); sub('sub_pg8', c, 'pro'); await changed(c);
    let f;
    [st, j, f] = await portalFor('pg8', { plan: 'business' });
    ok('a chosen plan opens Stripe\'s page to confirm that plan', st === 200 && !!j.url && f.length === 1 && f[0][FLOW] === 'subscription_update_confirm' && f[0][UPD + '[subscription]'] === 'sub_pg8'
        && f[0][UPD + '[items][0][id]'] === 'si_sub_pg8' && f[0][UPD + '[items][0][price]'] === 'price_business' && f[0][UPD + '[items][0][quantity]'] === '1', JSON.stringify(f));
    ok('and comes back to the dashboard', f[0]?.customer === c && f[0]['flow_data[after_completion][type]'] === 'redirect' && f[0]['flow_data[after_completion][redirect][return_url]'] === 'https://web.bytesfx.com/dashboard/?billing=back' && f[0].return_url === 'https://web.bytesfx.com/dashboard/?billing=back', JSON.stringify(f));
    [st, , f] = await portalFor('pg8', { plan: 'free' });
    ok('Free opens Stripe\'s page to cancel', st === 200 && f[0]?.[FLOW] === 'subscription_cancel' && f[0]['flow_data[subscription_cancel][subscription]'] === 'sub_pg8', JSON.stringify(f));
    [st, , f] = await portalFor('pg8');
    ok('with no plan named it is the plain page', st === 200 && f.length === 1 && !f[0][FLOW], JSON.stringify(f));
    [st, , f] = await portalFor('pg8', { plan: 'pro' });
    ok('and with the plan they have', st === 200 && f.length === 1 && !f[0][FLOW], JSON.stringify(f));
    for (const p of ['enterprise', 'gold', '__proto__', 7]) { [st] = await portalFor('pg8', { plan: p }); ok('refused: moving to "' + p + '"', st === 400, st); }
    S.portal = form => !!form[FLOW];
    [st, j, f] = await portalFor('pg8', { plan: 'starter' });
    ok('if Stripe will not open that page, the plain one is given', st === 200 && !!j.url && f.length === 2 && !f[1][FLOW], st + ' ' + JSON.stringify(f));
    S.portal = null;
    S.fail = x => x.path === '/billing_portal/sessions';
    [st, , f] = await portalFor('pg8', { plan: 'starter' });
    ok('a Stripe that is down is said to be, not asked twice', st === 502 && f.length === 1, st + ' ' + f.length);
    S.fail = null;
    S.fail = x => x.path === '/prices';
    [st, , f] = await portalFor('pg8', { plan: 'starter' });
    ok('if only the price can\'t be looked up, the plain page is given', st === 200 && f.length === 1 && !f[0][FLOW], st + ' ' + JSON.stringify(f));
    S.fail = null;
    S.prices.starter.active = false;
    [st, , f] = await portalFor('pg8', { plan: 'starter' });
    ok('a plan with no right price in Stripe gives the plain page', st === 200 && !f[0][FLOW], st);
    S.prices.starter.active = true;
    const s = S.subs.get('sub_pg8');
    s.status = 'past_due'; await changed(c);
    [st, , f] = await portalFor('pg8', { plan: 'business' });
    ok('nobody moves up with a payment overdue: the plain page', st === 200 && !f[0][FLOW], JSON.stringify(f));
    [st, , f] = await portalFor('pg8', { plan: 'free' });
    ok('and what is overdue decides how they cancel: here on our own page', st === 409 && !f.length, st + JSON.stringify(f));
    s.status = 'active'; s.cancel_at_period_end = true; await changed(c);
    [st, , f] = await portalFor('pg8', { plan: 'free' });
    ok('a subscription already cancelled opens the plain page, where it can be kept', st === 200 && !f[0][FLOW], JSON.stringify(f));
    s.cancel_at_period_end = false; s.schedule = 'sub_sched_none'; await changed(c);
    [st, , f] = await portalFor('pg8', { plan: 'starter' });
    ok('so does one with a move booked', st === 200 && !f[0][FLOW], JSON.stringify(f));
    s.schedule = null; s.items.data.push({ id: 'si_other', price: S.prices.starter }); await changed(c);
    [st, , f] = await portalFor('pg8', { plan: 'business' });
    ok('and one with two things on it, which Stripe cannot change this way', st === 200 && !f[0][FLOW], JSON.stringify(f));
    client('pg9'); await buy('pg9');
    [st, , f] = await portalFor('pg9', { plan: 'free' });
    ok('a client with no subscription has nothing to cancel: the plain page', st === 200 && !f[0][FLOW], st);
    let last; for (let i = 0; i < 25; i++) [last] = await portalFor('pg8');
    ok('Stripe\'s page is not opened without end', last === 429 && !S.calls.length, last);
});
await part('Stripe\'s own page doesn\'t change plans: ours shows first what a smaller one takes away', async () => {
    const c = await joined('ps1'); sub('sub_ps1', c, 'pro'); await changed(c);
    const own = () => [...S.sets.values()].filter(s => !s.is_default), forget = () => { for (const k of [...kv.keys()]) if (k.startsWith('portal_page:')) kv.delete(k); };
    const sets = (method) => S.calls.filter(x => x.method === method && x.path.startsWith('/billing_portal/configurations')).length;
    const again = () => { for (const k of [...kv.keys()]) if (k.startsWith('rl:portal:')) kv.delete(k); };
    forget(); S.sets.forEach(s => { if (!s.is_default) S.sets.delete(s.id); });
    let f; [st, j, f] = await portalFor('ps1'); const set = own()[0];
    ok('"Manage billing" opens the page with settings of our own', st === 200 && !!j.url && f.length === 1 && own().length === 1 && f[0].configuration === set.id, st + JSON.stringify(f));
    const F = set?.form || {};
    ok('in which no plan can be changed', F['features[subscription_update][enabled]'] === 'false' && !Object.keys(F).some(k => /subscription_update|products/.test(k) && !k.endsWith('[enabled]')), JSON.stringify(F));
    ok('and the rest is as in the Dashboard', JSON.stringify(Object.entries(F).filter(([k]) => !/metadata|subscription_update/.test(k)).sort()) === JSON.stringify(Object.entries({
        'business_profile[headline]': 'BytesFX plans', 'business_profile[privacy_policy_url]': 'https://web.bytesfx.com/privacy-policy.html',
        'features[customer_update][enabled]': 'true', 'features[customer_update][allowed_updates][0]': 'email', 'features[customer_update][allowed_updates][1]': 'address', 'features[invoice_history][enabled]': 'true', 'features[payment_method_update][enabled]': 'true',
        'features[subscription_cancel][enabled]': 'true', 'features[subscription_cancel][mode]': 'at_period_end', 'features[subscription_cancel][proration_behavior]': 'none', 'features[subscription_cancel][cancellation_reason][enabled]': 'true',
        'features[subscription_cancel][cancellation_reason][options][0]': 'too_expensive', 'features[subscription_cancel][cancellation_reason][options][1]': 'other', 'features[subscription_pause][enabled]': 'false',
    }).sort()), JSON.stringify(F));
    [st, , f] = await portalFor('ps1'); ok('they are made once', f[0].configuration === set.id && S.calls.length === 1, S.calls.length);
    forget(); [st, , f] = await portalFor('ps1'); ok('and found again if we forgot them', f[0].configuration === set.id && own().length === 1 && sets('POST') === 0, own().length);
    for (const plan of ['business', 'starter', 'free']) { [st, , f] = await portalFor('ps1', { plan }); ok(`our own button (${plan}) keeps the Dashboard's settings: Stripe needs the plan in them`, st === 200 && !!f[0][FLOW] && !f[0].configuration, JSON.stringify(f)); }
    S.portal = form => !!form[FLOW]; [st, , f] = await portalFor('ps1', { plan: 'starter' }); S.portal = null;
    ok('so does the plain page after such a button: they have seen the list', st === 200 && f.length === 2 && !f[1].configuration, JSON.stringify(f));
    S.prices.starter.active = false; [st, , f] = await portalFor('ps1', { plan: 'starter' }); S.prices.starter.active = true;
    ok('also if Stripe couldn\'t be asked for that move at all', st === 200 && f.length === 1 && !f[0][FLOW] && !f[0].configuration, JSON.stringify(f));
    const s = S.subs.get('sub_ps1'); s.schedule = 'sub_sched_none'; await changed(c); [st, , f] = await portalFor('ps1');
    ok('a booked move can only be taken back where plans can be changed', st === 200 && !f[0].configuration, JSON.stringify(f));
    s.schedule = null; await changed(c); again();

    // The Dashboard's settings change
    S.calls.length = 0; await check(); ok('the daily check leaves them alone while nothing changed', sets('GET') === 1 && sets('POST') === 0, `${sets('GET')} ${sets('POST')}`);
    S.sets.get('bpc_default').business_profile.headline = null; S.calls.length = 0; await check(); const newer = own().filter(x => x.active);
    ok('and makes them again after a change', newer.length === 1 && newer[0].id !== set.id && !('business_profile[headline]' in newer[0].form) && !S.sets.get(set.id).active, JSON.stringify(own().map(x => [x.id, x.active])));
    [st, , f] = await portalFor('ps1'); ok('the next one uses the new ones', st === 200 && f.length === 1 && f[0].configuration === newer[0].id, JSON.stringify(f));

    // Whatever goes wrong with them, a client reaches their card and their bills
    S.sets.delete(newer[0].id); [st, j, f] = await portalFor('ps1'); ok('gone from Stripe: the page opens as before', st === 200 && !!j.url && f.length === 2 && !f[1].configuration, st + JSON.stringify(f));
    [st, , f] = await portalFor('ps1'); ok('and the next time they are made anew', st === 200 && f.length === 1 && !!f[0].configuration && f[0].configuration !== newer[0].id, JSON.stringify(f));
    for (const [why, on] of [['refuses it', () => { S.refuse = x => x.path === '/billing_portal/configurations' && x.method === 'POST'; }], ['is down for it', () => { S.fail = x => x.path === '/billing_portal/configurations'; }], ['has no settings', () => { S.sets.get('bpc_default').active = false; }]]) {
        forget(); S.sets.forEach(x => { if (!x.is_default) S.sets.delete(x.id); }); on(); again();
        [st, j, f] = await portalFor('ps1'); const tries = S.calls.length; await portalFor('ps1');
        ok(`Stripe ${why}: the page opens as before, and it isn't tried at every press`, st === 200 && f.length === 1 && !f[0].configuration && tries > 1 && S.calls.length === 1, `${st} ${tries} ${S.calls.length}`);
        S.fail = S.refuse = null; S.sets.get('bpc_default').active = true;
    }
    S.refuse = x => x.path === '/billing_portal/configurations'; await check(); await check(); S.refuse = null;
    S.fail = x => x.path === '/billing_portal/configurations'; await check(); S.fail = null;
    ok('refused in the daily check: BytesFX is told once', db.prepare("SELECT COUNT(*) AS n FROM billing_notices WHERE key LIKE '%portal-page%'").get().n === 1, db.prepare("SELECT key FROM billing_notices WHERE key LIKE '%portal%'").all().length);
    await check(); forget(); again(); S.gate = x => x.path === '/billing_portal/configurations' ? new Promise(r => setTimeout(r, 7000)) : undefined; const t0 = Date.now(); [st, , f] = await portalFor('ps1'); const took = Date.now() - t0; S.gate = null;
    ok('a slow Stripe holds nobody up for long', st === 200 && !f[0].configuration && took < 5500, took);
});

// ── Other work on the same Stripe customer ──────────────────────────────────
const other = (id, customer, over = {}) => { sub(id, customer, 'starter'); Object.assign(S.subs.get(id).items.data[0], { price: price('retainer', 50000, { id: 'price_retainer', lookup_key: null, metadata: {} }), current_period_end: 1 }); Object.assign(S.subs.get(id), over); };
await part('a subscription for something else', async () => {
    const c = await joined('oth1');
    other('sub_ret1', c); e0 = errors.length;
    await changed(c);
    let b = await bill('oth1');
    ok('one for other work gives no plan, and is no fault', planOf('oth1') === 'free' && b.subscribed === false && b.canBuy === true && errors.length === e0, JSON.stringify(b) + errors.slice(e0));
    [st, j] = await buy('oth1');
    ok('and does not stop them buying one', st === 200 && !!j.url, st + ' ' + j.error);
    sub('sub_oth1', c, 'pro'); other('sub_ret2', c); e0 = errors.length;
    await changed(c);
    b = await bill('oth1');
    ok('a newer one does not hide the plan', planOf('oth1') === 'pro' && b.subscribed === true && row('oth1').subscription_id === 'sub_oth1' && errors.length === e0, planOf('oth1') + ' ' + errors.slice(e0));
    S.subs.get('sub_oth1').status = 'canceled'; await changed(c);
    ok('when the plan ends it ends, though the other goes on', planOf('oth1') === 'free' && (await bill('oth1')).subscribed === false, planOf('oth1'));
    const c2 = await joined('oth2'); sub('sub_oth2', c2, 'pro');
    S.subs.get('sub_oth2').items.data.unshift({ id: 'si_extra', current_period_end: 1, price: price('retainer', 1, { metadata: {} }) });
    await changed(c2);
    ok('on one subscription with two things, the plan and its dates are the plan\'s', planOf('oth2') === 'pro' && row('oth2').period_end > now, planOf('oth2') + ' ' + row('oth2').period_end);
    const c3 = await joined('oth3'); other('sub_oth3', c3, { metadata: { bytesfx_client_id: 'oth3' } }); e0 = errors.length;
    await changed(c3);
    ok('one we sold whose price names no plan is a fault, not other work', planOf('oth3') === 'free' && errors.slice(e0).some(x => /names no plan/.test(x)), errors.slice(e0).join());
});

// ── The order of the daily check ─────────────────────────────────────────────
await part('who is looked at first', async () => {
    const asked = async () => { S.calls.length = 0; await check(); return S.calls.filter(x => x.path === '/subscriptions').map(x => x.query.customer); };
    const a = await asked(), pays = new Set(db.prepare('SELECT customer_id c FROM billing WHERE subscription_id IS NOT NULL AND live = 1').all().map(r => r.c));
    const firstWithout = a.findIndex(c => !pays.has(c)), lastWith = a.findLastIndex(c => pays.has(c));
    ok('subscribers are looked at before those who never paid', lastWith > 0 && firstWithout > lastWith, firstWithout + ' ' + lastWith);
    // Cut short after four, day after day: everyone gets a turn, and one who always fails doesn't keep theirs
    const first = a[0], stop = 4;
    let seen = []; const failing = first;
    for (let d = 0; d < Math.ceil(pays.size / stop) + 1; d++) {
        let n = 0; S.calls.length = 0;
        S.fail = x => x.path === '/subscriptions' && (x.query.customer === failing || ++n > stop);
        db.prepare('UPDATE billing SET checked_at = checked_at - 1000').run();
        await check(); S.fail = null;
        seen = seen.concat(S.calls.filter(x => x.path === '/subscriptions').map(x => x.query.customer));
    }
    ok('a check that is cut short goes on with the others the next day', [...pays].every(c => seen.includes(c)), [...pays].filter(c => !seen.includes(c)).join());
});

// ── The chatbot's mode when nothing about the plan changes ───────────────────
await part('a mode that an admin chose', async () => {
    const c = await joined('mode1'); sub('sub_mode1', c, 'pro'); await changed(c);
    const choose = async (id, mode) => call('admin', 'POST', '/api/config', { clientId: id, settings: { mode } });
    await choose('mode1', 'scripted');
    ok('(the admin has chosen set questions)', cfgOf('mode1').mode === 'scripted');
    await setPlan('mode1', { plan: 'pro' });
    ok('saving a paying client\'s plan as it is keeps it', cfgOf('mode1').mode === 'scripted', cfgOf('mode1').mode);
    await setPlan('mode1', { extendTrialDays: 7 });
    ok('so do trial days', cfgOf('mode1').mode === 'scripted', cfgOf('mode1').mode);
    await setPlan('mode1', { endTrial: true });
    ok('and the end of a trial', cfgOf('mode1').mode === 'scripted', cfgOf('mode1').mode);
    client('mode2'); await setPlan('mode2', { plan: 'business' }); await choose('mode2', 'ai'); await setPlan('mode2', { plan: 'business' });
    ok('the same for a plan set by hand', cfgOf('mode2').mode === 'ai', cfgOf('mode2').mode);
    await setPlan('mode2', { plan: 'pro' }); await setPlan('mode2', { plan: 'business' });
    ok('a plan that does change still moves the chatbot to its best mode', cfgOf('mode2').mode === 'ai_plus', cfgOf('mode2').mode);
    // A save that stopped half way: saving again is how an admin puts it right
    kv.set('client:mode2', JSON.stringify({ ...cfgOf('mode2'), mode: 'scripted', planMark: 'older' }));
    await setPlan('mode2', { plan: 'business' });
    ok('and saving again still finishes a change that was left half done', cfgOf('mode2').mode === 'ai_plus', cfgOf('mode2').mode);
    kv.set('client:mode1', JSON.stringify({ ...cfgOf('mode1'), mode: 'scripted', fittedTo: 'free' }));
    await setPlan('mode1', { plan: 'pro' });
    ok('for a plan that Stripe pays for too', cfgOf('mode1').mode === 'ai', cfgOf('mode1').mode);
    client('mode3', 'free', {}, 0); await setPlan('mode3', { extendTrialDays: 7 });
    ok('a trial that starts again switches AI replies on', cfgOf('mode3').mode === 'ai', cfgOf('mode3').mode);
    await setPlan('mode3', { endTrial: true });
    ok('and one that is ended switches them off', cfgOf('mode3').mode === 'scripted', cfgOf('mode3').mode);
});

// ── Emails to BytesFX ────────────────────────────────────────────────────────
const RESEND = ['re', 'made', 'up'].join('_');
kv.set('mail:agency_demo', JSON.stringify({ provider: 'resend', apiKey: RESEND, fromEmail: 'bot@bytesfx.test', fromName: 'BytesFX' }));
kv.set('client:default', JSON.stringify({ alertEmail: 'owner@bytesfx.test' }));
const post = () => mod.__internals.sendBillingNotices?.(env);
// Sends what is waiting, and returns only what is new and about this client
const mailed = async (about) => { const from = S.mails.length; for (let i = 0; i < 60; i++) { const n = S.mails.length; await post(); if (S.mails.length === n) break; } return S.mails.slice(from).filter(m => m.html.includes(about) || m.subject.includes(about)); };
await mailed('x'); // what the tests above left
await part('what BytesFX is told', async () => {
    const c = await joined('tell1', 'free', { companyName: 'Tell <b>& Sons', alertEmail: 'theirs@tell1.com' });
    sub('sub_tell1', c, 'starter');
    const s = S.subs.get('sub_tell1'), say1 = async () => { await changed(c); return mailed('tell1'); };
    await Promise.all([changed(c), hook('invoice.paid', { customer: c }), changed(c), bill('tell1', '?check=1')]);
    await check(); await changed(c);
    let m = await mailed('tell1');
    ok('a sale is told once, however many messages and checks see it', m.length === 1 && /New subscription/.test(m[0].subject) && /Starter/.test(m[0].subject), JSON.stringify(m.map(x => x.subject)));
    ok('with who, and where to look in Stripe', /Tell &lt;b&gt;&amp; Sons/.test(m[0]?.html || '') && !/<b>&/.test(m[0]?.html || '') && (m[0]?.html || '').includes('https://dashboard.stripe.com/subscriptions/sub_tell1'), m[0]?.html);
    ok('only ever to BytesFX', S.mails.every(x => x.to === 'owner@bytesfx.test'), [...new Set(S.mails.map(x => x.to))].join());
    s.items.data[0].price = S.prices.business; m = await say1();
    ok('a move is told, from what to what', m.length === 1 && /Starter to Business/.test(m[0].html + m[0].subject), JSON.stringify(m));
    s.cancel_at_period_end = true; m = await say1();
    ok('a cancellation is told, with its date', m.length === 1 && /cancelled/i.test(m[0].subject) && /ends on \d+ \w+ 20\d\d\. They move/.test(m[0].html), JSON.stringify(m));
    m = await say1();
    ok('once', m.length === 0, m.length);
    s.cancel_at_period_end = false; m = await say1();
    ok('one that is taken back is told', m.length === 1 && /staying/i.test(m[0].subject), JSON.stringify(m));
    s.status = 'past_due'; m = await say1();
    ok('a failed payment is told', m.length === 1 && /payment failed/i.test(m[0].subject), JSON.stringify(m));
    m = [...await say1(), ...await say1()]; await check(); m.push(...await mailed('tell1'));
    ok('once, not at every try', m.length === 0, JSON.stringify(m));
    s.cancel_at_period_end = true; m = await say1();
    ok('a cancellation with a payment overdue can end sooner than its date', m.length === 1 && /ends on \d+ \w+ 20\d\d, or sooner if the overdue payment keeps failing/.test(m[0].html), JSON.stringify(m));
    s.cancel_at_period_end = false; await say1();
    s.status = 'active'; m = await say1();
    ok('and that it was paid after all', m.length === 1 && /paid/i.test(m[0].subject), JSON.stringify(m));
    s.status = 'unpaid'; m = await say1();
    ok('one that is no longer tried is told, with what the client has now', m.length === 1 && /Free/.test(m[0].html), JSON.stringify(m));
    s.status = 'canceled'; s.cancellation_details = { reason: 'payment_failed' }; m = await say1();
    ok('the end is told, with why', m.length === 1 && /ended/i.test(m[0].subject) && /payment/i.test(m[0].html), JSON.stringify(m));
    m = await say1(); ok('once too', m.length === 0, m.length);
    sub('sub_tell1b', c, 'pro'); m = await say1();
    ok('coming back is a new sale', m.length === 1 && /New subscription/.test(m[0].subject), JSON.stringify(m));
    other('sub_tell1c', c, { status: 'past_due' }); m = await say1();
    ok('a failed payment for other work is not ours to tell', m.length === 0, JSON.stringify(m));
    // Who bought it, as the payment page kept it on the subscription
    const kept = async (id, metadata) => { const cus = await joined(id); sub(`sub_${id}`, cus, 'starter'); if (metadata !== undefined) S.subs.get(`sub_${id}`).metadata = metadata; await changed(cus); return mailed(id); };
    m = await kept('who1', { bytesfx_client_id: 'who1', buyer: 'business', country: 'DE' });
    ok('a sale says that a business bought it, and its country', m.length === 1 && m[0].html.includes('<p>They bought Starter and it is switched on.</p><p>Bought for a business. Country: Germany.</p>'), m[0]?.html);
    m = await kept('who2', { buyer: 'private', country: 'US' });
    ok('or a private individual', m.length === 1 && m[0].html.includes('<p>Bought by a private individual. Country: United States.</p>'), m[0]?.html);
    for (const [id, metadata] of [['who3', undefined], ['who4', { buyer: 'business' }], ['who5', { buyer: '<i>', country: 'DE' }], ['who6', { buyer: 'business', country: 'Atlantis' }], ['who7', null]]) {
        m = await kept(id, metadata);
        ok(`a sale without both answers is told without them (${JSON.stringify(metadata)})`, m.length === 1 && /New subscription/.test(m[0].subject) && !/Bought|Country|<p><\/p>/.test(m[0].html) && planOf(id) === 'starter', JSON.stringify(m));
    }
    ok('no email carries more than it needs', !S.mails.some(x => /theirs@|@(?!bytesfx)[a-z0-9]+\.com/.test(x.html + x.subject)));
});
await part('what goes wrong', async () => {
    const c = await joined('tell2'); sub('sub_t2a', c, 'pro'); sub('sub_t2b', c, 'starter');
    await changed(c); await changed(c);
    let m = await mailed('tell2');
    ok('two subscriptions at once are told, once a week', m.filter(x => /needs a look/i.test(x.subject)).length === 1, JSON.stringify(m.map(x => x.subject)));
    db.prepare("UPDATE billing_notices SET key = key || 'old' WHERE client_id = 'tell2'").run();
    await changed(c); m = await mailed('tell2');
    ok('and again if it is still so the next week', m.filter(x => /needs a look/i.test(x.subject)).length === 1, JSON.stringify(m.map(x => x.subject)));
    client('tell3'); S.prices.pro.unit_amount = 1; [st] = await buy('tell3', 'pro'); await buy('tell3', 'pro'); resetPrices();
    m = await mailed('Pro');
    ok('a plan that can\'t be sold is told once', st === 503 && m.filter(x => /can't be bought/i.test(x.subject)).length === 1, st + JSON.stringify(m.map(x => x.subject)));
    const g = await joined('tell4'); await remove('tell4'); sub('sub_t4', g, 'starter');
    await hook('checkout.session.completed', { customer: g, metadata: { bytesfx_client_id: 'tell4' } });
    m = await mailed('tell4');
    ok('a payment by a client who was deleted asks for a refund', m.length === 1 && /refund/i.test(m[0].subject) && /cancelled/i.test(m[0].html), JSON.stringify(m));
    db.prepare("DELETE FROM billing_notices WHERE key LIKE 'problem:%:daily%'").run(); // told by the tests above
    S.fail = x => x.path === '/subscriptions'; await check(); await check(); S.fail = null;
    m = await mailed('daily payment check');
    ok('a daily check that stops early is told, once that day', m.length === 1, JSON.stringify(m.map(x => x.subject)));
});
await part('when mail is slow, down or not set up', async () => {
    const c = await joined('tell5'); sub('sub_t5', c, 'pro');
    let sending = false; S.mailGate = async () => { sending = true; };
    st = await changed(c); S.mailGate = null;
    ok('no email is sent while Stripe waits for its answer', st === 200 && !sending && planOf('tell5') === 'pro', st + ' ' + sending);
    S.mailDown = true; await post();
    ok('a mail service that is down is not asked again at once', (S.mailDown = false, (await mailed('tell5')).length === 0));
    db.prepare('UPDATE billing_notices SET next_at = 0 WHERE sent_at = 0').run();
    // Two runs of the every-minute job at the same time
    const from = S.mails.length; await Promise.all([post(), post()]);
    ok('the email goes out later, once', S.mails.slice(from).filter(x => x.html.includes('tell5')).length === 1, JSON.stringify(S.mails.slice(from).map(x => x.subject)));
    const kept = db.prepare("SELECT * FROM billing_notices WHERE client_id = 'tell5'").get();
    ok('and once sent, only the note that it was sent is kept', kept?.sent_at > 0 && !kept.subject && !kept.body, JSON.stringify(kept));
    const c6 = await joined('tell6'); sub('sub_t6', c6, 'pro'); await changed(c6);
    S.mailDown = true; e0 = errors.length; let tries = 0;
    for (; tries < 11; tries++) { db.prepare('UPDATE billing_notices SET next_at = 0').run(); await post(); }
    const early = errors.length - e0; db.prepare('UPDATE billing_notices SET next_at = 0').run(); await post();
    S.mailDown = false;
    ok('after about two days without mail the log says so', early === 0 && errors.slice(e0).some(x => /notice/i.test(x)), early + ' ' + errors.slice(e0));
    const waits = db.prepare("SELECT next_at n FROM billing_notices WHERE client_id = 'tell6'").get().n - Date.now();
    ok('it is then tried every six hours', waits > 5.9 * 3600e3 && waits < 6.1 * 3600e3, waits);
    db.prepare('UPDATE billing_notices SET next_at = 0').run();
    ok('and still goes out once mail works', (await mailed('tell6')).length === 1);
    const c61 = await joined('tell61'); sub('sub_t61', c61, 'pro'); await changed(c61);
    const sender = kv.get('mail:agency_demo'); kv.delete('mail:agency_demo');
    for (let i = 0; i < 20; i++) { db.prepare('UPDATE billing_notices SET next_at = 0').run(); await post(); }
    kv.set('mail:agency_demo', sender);
    ok('with no sender set up it waits, and goes out as soon as there is one', (await mailed('tell61')).length === 1);
    onRun = async (sql) => { if (/billing_notices/.test(sql)) throw new Error('d1 down'); };
    const c7 = await joined('tell7'); sub('sub_t7', c7, 'pro');
    st = await changed(c7);
    ok('a notice that can\'t be kept holds up no plan', st === 200 && planOf('tell7') === 'pro' && row('tell7').pending === 0, st + ' ' + planOf('tell7'));
    onRun = null; await changed(c7);
    ok('and is made up for at the next look', (await mailed('tell7')).length === 1);
    // The move is written down, and then the database fails before the plan has moved. Stripe sends it again
    S.subs.get('sub_t7').items.data[0].price = S.prices.business;
    onRun = async (sql) => { if (/^UPDATE crm_settings/.test(sql)) { onRun = null; throw new Error('d1 down'); } };
    const twice = [await changed(c7).catch(() => 500), await changed(c7)];
    const moved = await mailed('tell7');
    ok('a move that needed a second try is told', planOf('tell7') === 'business' && twice[1] === 200 && moved.length === 1 && /Pro to Business/.test(moved[0].html), twice + ' ' + planOf('tell7') + JSON.stringify(moved));
    env = { ...ON, STRIPE_SECRET_KEY: '' };
    let asked = 0; onSql = () => { asked++; }; await post(); onSql = null;
    ok('with no Stripe key the job asks the database nothing', asked === 0 && typeof mod.__internals.sendBillingNotices === 'function', asked);
});
await part('notices in odd cases', async () => {
    env = ON;
    const has = (list, re) => list.filter(m => re.test(m.subject + m.html)).length;
    const c = await joined('odd1'); sub('sub_o1', c, 'starter'); await changed(c); await mailed('odd1');
    // Another message takes over while this one is saving the move
    S.subs.get('sub_o1').items.data[0].price = S.prices.pro;
    onRun = async (sql) => { if (/^UPDATE billing SET pending = 0/.test(sql)) { onRun = null; await changed(c); } };
    await changed(c); onRun = null;
    let m = await mailed('odd1');
    ok('a move that two messages share is told once', planOf('odd1') === 'pro' && m.length === 1 && has(m, /Starter to Pro/) === 1, JSON.stringify(m));
    // The recorded subscription's price loses its plan, and it carries no mark of ours
    e0 = errors.length;
    S.subs.get('sub_o1').items.data[0].price = price('pro', 7900, { id: 'price_bare', metadata: {} }); await changed(c);
    m = await mailed('odd1');
    ok('the subscription on record stays ours when its price names no plan', planOf('odd1') === 'pro' && errors.slice(e0).some(x => /names no plan/.test(x)) && has(m, /names no plan/) === 1, planOf('odd1') + JSON.stringify(m));
    db.prepare("DELETE FROM billing_notices WHERE client_id = 'odd1' AND key LIKE 'problem:%'").run();
    S.subs.delete('sub_o1'); await changed(c); m = await mailed('odd1');
    ok('one that Stripe no longer shows is told, and the plan stays', planOf('odd1') === 'pro' && has(m, /needs a look/) === 1, JSON.stringify(m));
    const c2 = await joined('odd2'); sub('sub_o2', c2, 'pro', 'past_due'); await changed(c2); m = await mailed('odd2');
    ok('a first payment that failed is no sale', has(m, /New subscription/) === 0 && has(m, /Payment failed/) === 1, JSON.stringify(m));
    // The same note is written by another request between the look and the save. The next one in line is still kept
    const c3 = await joined('odd3'); sub('sub_o3', c3, 'pro'); S.subs.get('sub_o3').cancel_at_period_end = true; e0 = errors.length;
    onRun = async (sql) => { if (/INTO billing_notices/.test(sql)) { onRun = null; db.prepare("INSERT INTO billing_notices (key, client_id, subject, body, link) VALUES ('sale:sub_o3', 'odd3', 'x odd3', '', '')").run(); } };
    await changed(c3); onRun = null; m = await mailed('odd3');
    ok('a note that is there already stops no other', has(m, /Subscription cancelled/) === 1 && errors.length === e0, JSON.stringify(m) + errors.slice(e0));
    db.prepare("UPDATE billing_notices SET sent_at = 1 WHERE client_id = 'odd3'").run();
    await check(); await changed(c3); m = await mailed('odd3');
    ok('a sale from months ago is not told again after the clean-up', m.length === 0, JSON.stringify(m));
    // Deleted with an email still waiting
    const c4 = await joined('odd4'); sub('sub_o4', c4, 'pro'); await changed(c4); await remove('odd4'); m = await mailed('odd4');
    ok('one that was waiting when the client was deleted is sent, then forgotten', m.length === 1 && db.prepare("SELECT COUNT(*) n FROM billing_notices WHERE client_id = 'odd4'").get().n === 0, JSON.stringify(m));
    const c5 = await joined('odd5'); S.gone.add(c5); await check(); await check(); S.gone.delete(c5); m = await mailed('odd5');
    ok('a client the daily check can\'t look up is told once', has(m, /could not be looked up/) === 1, JSON.stringify(m));
    client('odd6');
    st = await hook('checkout.session.completed', { customer: 'cus_unknown', metadata: { bytesfx_client_id: 'odd6' } }); m = await mailed('odd6');
    ok('so is a payment with no billing record', st === 200 && has(m, /no billing record/) === 1, st + JSON.stringify(m));
    const c7 = await joined('odd7'); sub('sub_o7', c7, 'pro'); S.subs.get('sub_o7').schedule = 'sub_sched_none';
    S.fail = x => x.path.startsWith('/subscription_schedules'); db.prepare("DELETE FROM billing_notices WHERE key LIKE 'problem:%:booked%'").run();
    await changed(c7); S.fail = null; m = await mailed('booked move');
    ok('and a booked move that can\'t be read', m.length === 1 && planOf('odd7') === 'pro', JSON.stringify(m));
    S.subs.delete('sub_o7');
});
await part('notices that must not be lost or mislead', async () => {
    env = ON;
    const has = (list, re) => list.filter(m => re.test(m.subject + m.html)).length, subject = (list) => list.map(m => m.subject).join(' | ');
    const c = await joined('ret1'); sub('sub_r1', c, 'pro'); const s = S.subs.get('sub_r1');
    const step = async (over) => { Object.assign(s, over); await changed(c); return mailed('ret1'); };
    await step({});
    await step({ cancel_at_period_end: true }); await step({ cancel_at_period_end: false });
    let m = await step({ cancel_at_period_end: true });
    ok('a second cancellation for the same day is told too', has(m, /Subscription cancelled/) === 1, subject(m));
    await step({ cancel_at_period_end: false }); await step({ status: 'past_due' }); await step({ status: 'active' });
    m = await step({ status: 'past_due' });
    ok('so is a second failed payment in one month', has(m, /Payment failed/) === 1, subject(m));
    ok('every email says when', has(m, /20\d\d, \d\d:\d\d UTC/) === 1, m[0]?.html);
    await step({ status: 'unpaid' });
    m = await step({ items: { data: [{ ...s.items.data[0], current_period_end: s.items.data[0].current_period_end + 30 * 86400 }] } });
    ok('one that stays unpaid is not told every month', m.length === 0, subject(m));
    await step({ cancel_at_period_end: true }); m = await step({ cancel_at_period_end: false });
    ok('a cancellation taken back while unpaid says what it means', m.length === 1 && !/null|undefined/.test(m[0].html), JSON.stringify(m));
    await step({ status: 'active' }); await step({ status: 'paused' }); m = await step({ status: 'active' });
    ok('a pause that ends is not called a payment', m.length === 1 && !/overdue|paid after all/i.test(m[0].html + m[0].subject), JSON.stringify(m));
    // The move reaches the client, but the note about it can't be written
    s.items.data[0].price = S.prices.starter;
    onRun = async (sql) => { if (/INTO billing_notices/.test(sql)) throw new Error('d1 down'); };
    await changed(c); onRun = null;
    ok('a move whose note was lost is told at the next look', planOf('ret1') === 'starter' && has(await mailed('ret1'), /Pro to Starter/) === 0 && has(await step({}), /Pro to Starter/) === 1);
    const eight = await Promise.all(Array.from({ length: 8 }, () => { s.items.data[0].price = S.prices.pro; return changed(c); }));
    m = await mailed('ret1');
    ok('eight messages at once tell a move once', eight.every(x => x === 200) && has(m, /Starter to Pro/) === 1, eight + subject(m));
    // A new one of ours, sold with a price that names no plan
    s.status = 'canceled'; sub('sub_r2', c, 'pro'); Object.assign(S.subs.get('sub_r2'), { metadata: { bytesfx_client_id: 'ret1' } });
    S.subs.get('sub_r2').items.data[0].price = price('pro', 7900, { id: 'price_bare', metadata: {} });
    m = await step({});
    ok('a price that names no plan is not told as a sale', has(m, /New subscription/) === 0 && has(m, /needs a look/) === 1, JSON.stringify(m));
    const c2 = await joined('ret2'); sub('sub_r3', c2, 'pro'); await changed(c2); await mailed('ret2'); sub('sub_r4', c2, 'starter'); await changed(c2);
    m = await mailed('ret2');
    ok('two at once doesn\'t claim that the plan stayed', has(m, /2 subscriptions at once/) === 1 && has(m, /left as it was/) === 0, JSON.stringify(m));

    // A refund that is owed
    const paidLate = async (id) => { const g = await joined(id); await remove(id); sub('sub_' + id, g, 'starter'); return [g, () => hook('checkout.session.completed', { customer: g, metadata: { bytesfx_client_id: id } }).catch(() => 500)]; };
    const [g1, send1] = await paidLate('gone1');
    onRun = async (sql) => { if (/INTO billing_notices/.test(sql)) throw new Error('d1 down'); };
    const first = await send1(); onRun = null;
    const again = await send1(); m = await mailed('gone1');
    ok('a refund note that can\'t be written makes Stripe send the message again', first >= 500 && again === 200 && has(m, /refund/i) === 1 && S.subs.get('sub_gone1').status === 'canceled', first + ' ' + again + subject(m));
    const [, send2] = await paidLate('gone2');
    S.fail = x => { if (x.method === 'DELETE') { S.subs.get('sub_gone2').status = 'canceled'; return true; } };
    const cut = await send2(); S.fail = null;
    const later = await send2(); m = await mailed('gone2');
    ok('nor is it lost with Stripe\'s answer to the cancellation', cut >= 500 && later === 200 && has(m, /refund/i) === 1, cut + ' ' + later + subject(m));

    // Names
    client('name1', 'free', { companyName: 'Acme\nRefund the last payment\r\n  now' });
    await buy('name1'); sub('sub_n1', row('name1').customer_id, 'pro'); await changed(row('name1').customer_id); m = await mailed('name1');
    ok('a line break in a name adds no line', m.length === 1 && !/[\r\n]/.test(m[0].subject) && m[0].html.includes('Acme Refund the last payment now (name1)'), JSON.stringify(m));

    // The settings store fails during the daily check: our fault, and one email
    db.prepare("DELETE FROM billing_notices WHERE key LIKE 'problem:%'").run();
    const get = KV.get; KV.get = async (k) => { if (k.startsWith('client:') && k !== 'client:default') throw new Error('kv down'); return get(k); };
    await check(); KV.get = get;
    m = await mailed('daily payment check');
    ok('a fault of our own in the daily check is one email, not one for each client', m.length === 1 && db.prepare("SELECT COUNT(*) n FROM billing_notices WHERE key LIKE '%:check:%'").get().n <= S.gone.size && S.gone.size < 6, subject(m));

    // Two things on one subscription, the first tagged for something else
    const c5 = await joined('tag1'); sub('sub_tag', c5, 'pro');
    S.subs.get('sub_tag').items.data.unshift({ id: 'si_seo', current_period_end: 1, price: price('seo', 1, { id: 'price_seo', metadata: { plan: 'seo-gold' } }) });
    await changed(c5);
    ok('a tag that isn\'t one of our plans doesn\'t hide the one that is', planOf('tag1') === 'pro' && row('tag1').period_end > now, planOf('tag1'));
    S.subs.delete('sub_tag');

    // The plan ends while an admin adds trial days to it
    const c6 = await joined('race1'); sub('sub_race', c6, 'pro'); await changed(c6);
    onRun = async (sql) => { if (/^INSERT INTO crm_settings/.test(sql)) { onRun = null; S.subs.get('sub_race').status = 'canceled'; await changed(c6); } };
    await setPlan('race1', { extendTrialDays: 7 }); onRun = null;
    ok('trial days added as a plan ends still switch AI replies on', planOf('race1') === 'free' && cfgOf('race1').mode === 'ai', planOf('race1') + ' ' + cfgOf('race1').mode);
});
await part('the last bill of a plan that ended', async () => {
    const is = (...ids) => ids.map(id => S.invoices.get(id).status).join();
    const c = await joined('last1'); sub('sub_last', c, 'pro'); const s = S.subs.get('sub_last'); await changed(c); await mailed('last1');
    other('sub_lastx', c, { status: 'canceled' });
    bill1('in_open', 'sub_last'); bill1('in_given', 'sub_last', 'uncollectible'); bill1('in_up', 'sub_last', 'open', 'subscription_update');
    bill1('in_paid', 'sub_last', 'paid'); bill1('in_draft', 'sub_last', 'draft'); bill1('in_hand', 'sub_last', 'open', 'manual'); bill1('in_work', 'sub_lastx');
    for (const status of ['past_due', 'unpaid', 'paused', 'active']) { s.status = status; await changed(c); }
    s.cancel_at_period_end = true; await changed(c); await check();
    ok('no bill is touched while the subscription can go on', is('in_open', 'in_given', 'in_up') === 'open,uncollectible,open', is('in_open', 'in_given', 'in_up'));
    await mailed('last1'); s.status = 'canceled'; s.cancellation_details = { reason: 'payment_failed' };
    const all = await Promise.all([changed(c), hook('customer.subscription.deleted', { customer: c }), changed(c)]);
    ok('once it has ended, its unpaid bills are cancelled', planOf('last1') === 'free' && is('in_open', 'in_given', 'in_up') === 'void,void,void', planOf('last1') + ' ' + is('in_open', 'in_given', 'in_up'));
    ok('a paid one, a draft, one made by hand and one for other work are not', is('in_paid', 'in_draft', 'in_hand', 'in_work') === 'paid,draft,open,open', is('in_paid', 'in_draft', 'in_hand', 'in_work'));
    let m = await mailed('last1');
    ok('messages that arrive together do it without a false alarm', all.every(x => x === 200) && m.length === 1 && /ended/i.test(m[0].subject), all + JSON.stringify(m.map(x => x.subject)));
    ok('and the email about the end says what becomes of the bill', /unpaid bill/i.test(m[0]?.html || ''), m[0]?.html);

    for (const [id, what, method, path] of [['last2', 'reading', 'GET', /^\/invoices$/], ['last3', 'cancelling', 'POST', /^\/invoices\/\w+\/void$/]]) {
        const c = await joined(id); sub('sub_' + id, c, 'pro'); await changed(c); await mailed(id);
        bill1('in_' + id, 'sub_' + id); S.subs.get('sub_' + id).status = 'canceled';
        S.fail = x => x.method === method && path.test(x.path);
        const answered = [await changed(c), await changed(c)]; m = await mailed(id);
        ok(`a fault in ${what} the bill never holds up the plan`, answered.join() === '200,200' && planOf(id) === 'free' && is('in_' + id) === 'open', answered + ' ' + planOf(id));
        ok('BytesFX is told once, with what to do', m.filter(x => /needs a look/.test(x.subject) && /Void/.test(x.html) && /Invoices/.test(x.html)).length === 1 && m.length === 2, JSON.stringify(m));
        S.fail = null; await check();
        ok('and the next daily check does it', is('in_' + id) === 'void', is('in_' + id));
    }

    const c4 = await joined('last4'); sub('sub_last4', c4, 'pro'); await changed(c4); await mailed('last4');
    bill1('in_last4', 'sub_last4'); S.subs.get('sub_last4').status = 'canceled';
    S.subs.get('sub_last4').ended_at = Math.floor(Date.now() / 1000);
    S.gate = async x => { if (x.path === '/invoices/in_last4/void') gotPaid('in_last4'); };
    await changed(c4); S.gate = null; m = await mailed('last4');
    ok('one that is paid at that very moment is left, and BytesFX is told to look at a refund', is('in_last4') === 'paid' && m.length === 2 && m.filter(x => /refund/i.test(x.html)).length === 1 && !m.some(x => /needs a look/.test(x.subject)), JSON.stringify(m));

    const c5 = await joined('last5'); sub('sub_last5', c5, 'pro'); await changed(c5);
    bill1('in_last5', 'sub_last5'); S.subs.get('sub_last5').status = 'canceled'; S.fail = x => /\/void$/.test(x.path); await changed(c5); S.fail = null;
    sub('sub_again5', c5, 'starter'); await changed(c5); S.subs.get('sub_again5').status = 'past_due'; bill1('in_again5', 'sub_again5'); other('sub_work5', c5, { status: 'canceled' }); bill1('in_work5', 'sub_work5');
    await changed(c5); await check();
    ok('one that is left over when they buy again is still cancelled by the daily check, and only that one', planOf('last5') === 'starter' && row('last5').subscription_id === 'sub_again5' && is('in_last5', 'in_again5', 'in_work5') === 'void,open,open', is('in_last5', 'in_again5', 'in_work5'));
});
// Every bill of a plan that ended: what is voided, what is left, and what BytesFX hears of it
await part('bills of an ended plan', async () => {
    const is = (id) => S.invoices.get(id).status, has = (l, re) => l.filter(m => re.test(m.subject + m.html)).length, list = (l) => JSON.stringify(l.map(m => m.subject + ' ' + m.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')));
    const start = async (id) => { const c = await joined(id); sub('sub_' + id, c, 'pro'); await changed(c); await mailed(id); return [c, S.subs.get('sub_' + id)]; };
    const ends = (s, ago = 0) => Object.assign(s, { status: 'canceled', ended_at: Math.floor((Date.now() - ago) / 1000), cancellation_details: { reason: 'payment_failed' } });
    let [c, s] = await start('eb1'), m;
    // Paid from Stripe's own email, before we first look
    bill1('in_eb1', 'sub_eb1'); ends(s, 60000); gotPaid('in_eb1'); await changed(c); await check(); await changed(c); m = await mailed('eb1');
    ok('a bill paid after the plan ended, before we look, is told once', planOf('eb1') === 'free' && has(m, /refund/i) === 1, list(m));
    [c, s] = await start('eb2'); bill1('in_eb2', 'sub_eb2'); ends(s); gotPaid('in_eb2');
    onRun = async (sql) => { if (/INTO billing_notices/.test(sql)) throw new Error('d1 down'); }; await changed(c); onRun = null;
    await check(); m = await mailed('eb2');
    ok('nor is it lost when the note can\'t be written the first time', has(m, /refund/i) === 1, list(m));
    [c, s] = await start('eb3'); bill1('in_eb3a', 'sub_eb3', 'paid', 'subscription_create'); gotPaid('in_eb3a', Date.now() - 20 * DAY); bill1('in_eb3b', 'sub_eb3', 'paid'); gotPaid('in_eb3b', Date.now() - 10 * 60000);
    ends(s); await changed(c); await check(); m = await mailed('eb3');
    ok('bills paid before the plan ended ask for no refund', has(m, /refund/i) === 0, list(m));
    [c, s] = await start('eb4'); ends(s, 50 * DAY); bill1('in_eb4', 'sub_eb4'); gotPaid('in_eb4', Date.now() - 40 * DAY); await changed(c); await check(); m = await mailed('eb4');
    ok('nor does one that was paid long ago: its note may have been cleared away', has(m, /refund/i) === 0, list(m));
    // A plan that was cancelled runs out, and Stripe puts waiting work on a last bill
    for (const reason of ['subscription_cycle', 'subscription_update', 'manual']) {
        const id = 'eb5' + reason.length; [c, s] = await start(id); ends(s); bill1('in_' + id, 'sub_' + id, 'paid', reason, { lines: { data: [workLine()], has_more: false } }); gotPaid('in_' + id);
        await changed(c); await check(); m = await mailed(id);
        ok(`money for other work is not asked to be refunded (${reason})`, has(m, /refund/i) === 0, list(m));
    }
    [c, s] = await start('eb6'); bill1('in_eb6', 'sub_eb6', 'open', 'subscription_cycle', { lines: { data: [planLine(1), workLine()], has_more: false } }); ends(s); gotPaid('in_eb6'); await changed(c); m = await mailed('eb6');
    ok('a paid bill with both: only the plan\'s part is for refunding', has(m, /refund the plan part/i) === 1, list(m));
    // Unpaid, with something else on it
    const mixed = { eb7: [planLine(1), workLine()], eb8: [workLine()] };
    for (const [id, data] of Object.entries(mixed)) {
        [c, s] = await start(id); bill1('in_' + id, 'sub_' + id, 'open', 'subscription_cycle', { lines: { data, has_more: false } }); ends(s); await changed(c); await changed(c); await check(); m = await mailed(id);
        ok('an unpaid bill with other work on it is never cancelled by itself, and BytesFX is told what to do', is('in_' + id) === 'open' && has(m, /other work on it, so it was not cancelled/) === 1 && has(m, /Subscription ended/) === 1, is('in_' + id) + list(m));
    }
    const real = Date.now; Date.now = () => real() + 8 * DAY; await check(); m = await mailed('eb7'); const later = has(m, /so it was not cancelled/);
    S.invoices.get('in_eb7').status = 'void'; Date.now = () => real() + 16 * DAY; await check(); m = await mailed('eb7'); Date.now = real;
    ok('again each week, until it is settled', later === 1 && has(m, /so it was not cancelled/) === 0, later + list(m));
    [c, s] = await start('eb9'); s.items.data.push({ id: 'si_seo', current_period_end: 1, price: price('seo', 20000, { id: 'price_seo', metadata: {} }) }); bill1('in_eb9', 'sub_eb9', 'open', 'subscription_cycle', { lines: { data: [planLine(1), planLine(1)], has_more: false } });
    ends(s); await changed(c); m = await mailed('eb9');
    ok('nor is one of a subscription that also has other monthly work', is('in_eb9') === 'open' && has(m, /so it was not cancelled/) === 1, is('in_eb9') + list(m));
    for (const [id, all, want] of [['eba', [planLine(1), workLine()], 'open'], ['ebb', [planLine(1), moveLine(1)], 'void']]) {
        [c, s] = await start(id); bill1('in_' + id, 'sub_' + id, 'open', 'subscription_cycle', { lines: { data: [planLine(1)], has_more: true }, allLines: all }); ends(s); await changed(c);
        ok(`a long bill is read to its end before that (${want})`, is('in_' + id) === want, is('in_' + id));
    }
    [c, s] = await start('ebc'); bill1('in_ebc', 'sub_ebc', 'open', 'subscription_update', { lines: { data: [moveLine(1), moveLine(1, 'invoice_item_details')], has_more: false } }); ends(s); await changed(c);
    ok('the difference after a move is the plan\'s own', is('in_ebc') === 'void', is('in_ebc'));
    [c, s] = await start('ebd'); bill1('in_ebd1', 'sub_ebd', 'open', 'subscription_update', { inProgress: true }); bill1('in_ebd2', 'sub_ebd'); bill1('in_ebd3', 'sub_ebd'); ends(s); gotPaid('in_ebd3'); await changed(c); m = await mailed('ebd');
    ok('one bill that can\'t be cancelled doesn\'t hide the others', is('in_ebd1') === 'open' && is('in_ebd2') === 'void' && has(m, /refund the plan part/i) === 1 && has(m, /did not let us/) === 1, is('in_ebd2') + list(m));
    // The client is deleted here
    [c, s] = await start('ebe'); bill1('in_ebe', 'sub_ebe', 'open', 'subscription_cycle', { lines: { data: [planLine(1), workLine()], has_more: false } });
    onRun = async (sql) => { if (/INTO billing_notices/.test(sql)) throw new Error('d1 down'); }; const [no] = await remove('ebe'); onRun = null; const [yes] = await remove('ebe'); m = await mailed('ebe');
    ok('a client is not deleted before BytesFX can be told of a bill that is left', no >= 500 && yes === 200 && is('in_ebe') === 'open' && has(m, /nobody will remind you/) === 1, no + ' ' + yes + ' ' + is('in_ebe') + list(m));
    [c, s] = await start('ebf'); bill1('in_ebf', 'sub_ebf', 'open', 'subscription_cycle', { lines: { data: [planLine(1), workLine()], has_more: false } }); ends(s); await changed(c); await mailed('ebf'); await remove('ebf'); m = await mailed('ebf');
    ok('also when this week\'s email about it has gone out already', has(m, /nobody will remind you/) === 1 && is('in_ebf') === 'open', list(m));
    // More lines than Stripe sends at once
    [c, s] = await start('ebg'); bill1('in_ebg', 'sub_ebg', 'open', 'subscription_cycle', { lines: { data: [planLine(1)], has_more: true }, allLines: [...Array.from({ length: 120 }, (_, i) => ({ ...planLine(1), id: 'il_' + i })), { ...workLine(), id: 'il_last' }] }); ends(s); await changed(c);
    ok('a very long bill is read to its end too', is('in_ebg') === 'open', is('in_ebg'));
    [c, s] = await start('ebo'); bill1('in_ebo', 'sub_ebo', 'open', 'subscription_cycle', { lines: { data: [planLine(1)], has_more: true }, allLines: Array.from({ length: 120 }, () => planLine(1)) }); ends(s); S.calls.length = 0; // no ids: every page is the first
    S.gate = async () => { if (S.calls.length > 60) throw new Error('it never stops asking'); }; await changed(c); S.gate = null; m = await mailed('ebo');
    ok('a list that never ends is given up, and the bill is left', is('in_ebo') === 'open' && S.calls.length <= 60 && has(m, /did not let us/) === 1, S.calls.length + list(m));
    [c, s] = await start('ebh'); bill1('in_ebh', 'sub_ebh', 'open', 'subscription_cycle', { lines: { data: [planLine(1)], has_more: false, total_count: 2 }, allLines: [planLine(1), workLine()] }); ends(s); await changed(c);
    ok('and one that says it has more lines than it came with', is('in_ebh') === 'open', is('in_ebh'));
    [c, s] = await start('ebi'); bill1('in_ebi', 'sub_ebi', 'open', 'subscription_cycle', { lines: { data: [planLine(1), planLine(1, 'price_seo')], has_more: false } }); ends(s); await changed(c); m = await mailed('ebi');
    ok('monthly work that was taken off the subscription since is still other work', is('in_ebi') === 'open' && has(m, /so it was not cancelled/) === 1, is('in_ebi') + list(m));
    [c, s] = await start('ebp'); bill1('in_ebp', 'sub_ebp', 'open', 'subscription_cycle', { lines: { data: [planLine(1, 'price_starter', 'si_sub_ebp')], has_more: false } }); ends(s); await changed(c);
    ok('a month of the plan at an earlier price is not other work', is('in_ebp') === 'void', is('in_ebp'));
    for (const type of ['subscription_item_details', 'invoice_item_details']) {
        const id = 'ebq' + type.length; [c, s] = await start(id); bill1('in_' + id, 'sub_' + id, 'open', 'subscription_cycle', { lines: { data: [planLine(1), moveLine(1, type, 'price_seo', 'si_gone')], has_more: false } }); ends(s); await changed(c); m = await mailed(id);
        ok(`part of a month of other work is other work too (${type})`, is('in_' + id) === 'open' && has(m, /so it was not cancelled/) === 1, is('in_' + id) + list(m));
    }
    [c, s] = await start('ebr'); bill1('in_ebr', 'sub_ebr', 'open', 'subscription_update', { lines: { data: [moveLine(1, 'subscription_item_details', 'price_starter', 'si_old'), moveLine(1)], has_more: false } }); ends(s); await changed(c);
    ok('what was left of an earlier plan is not', is('in_ebr') === 'void', is('in_ebr'));
    [c, s] = await start('ebs'); ends(s); bill1('in_ebs', 'sub_ebs', 'paid', 'subscription_cycle', { lines: { data: [planLine(1, 'price_seo', 'si_gone'), moveLine(1, 'subscription_item_details', 'price_seo', 'si_gone')], has_more: false } }); gotPaid('in_ebs'); await changed(c); await check(); m = await mailed('ebs');
    ok('money for monthly work is not asked to be refunded', has(m, /refund/i) === 0, list(m));
    [c, s] = await start('ebt'); ends(s); bill1('in_ebt', 'sub_ebt', 'paid', 'subscription_cycle', { lines: { data: [planLine(1, 'price_starter', 'si_old')], has_more: false } }); gotPaid('in_ebt'); await changed(c); m = await mailed('ebt');
    ok('money for an earlier plan is', has(m, /refund the plan part/i) === 1, list(m));
    [c, s] = await start('ebj'); s.items.data.push({ id: 'si_seo', current_period_end: 1, price: price('seo', 20000, { id: 'price_seo', metadata: {} }) }); ends(s); await changed(c); m = await mailed('ebj');
    ok('monthly work that ended with the plan is told', has(m, /also had other work on it, and that has ended too/) === 1, list(m));
    for (const [id, auto, right, wrong] of [['ebk', false, /no longer collects it/, /may still try/], ['ebl', true, /may still try/, /no longer collects it/]]) {
        [c, s] = await start(id); bill1('in_' + id, 'sub_' + id, 'open', 'subscription_cycle', { auto_advance: auto, lines: { data: [workLine()], has_more: false } }); ends(s); await changed(c); m = await mailed(id);
        ok(`whether Stripe goes on collecting such a bill is said as it is (${auto})`, has(m, right) === 1 && has(m, wrong) === 0 && has(m, /Void it in Stripe first/) === 1, list(m));
    }
    [c, s] = await start('ebm'); bill1('in_ebm', 'sub_ebm', 'paid'); gotPaid('in_ebm', Date.now() - 3 * 60000); bill1('in_ebm0', 'sub_ebm', 'paid', 'subscription_cycle', { amount_paid: 0, status_transitions: { paid_at: Math.floor(Date.now() / 1000) } }); ends(s); await changed(c); m = await mailed('ebm');
    ok('a payment three minutes before the end counts, one of nothing doesn\'t', has(m, /refund the plan part/i) === 1 && /in_ebm"/.test(m.map(x => x.html).join()), list(m));
    [c, s] = await start('ebn'); bill1('in_ebn', 'sub_ebn', 'open', 'subscription_cycle', { inProgress: true }); ends(s); await changed(c); sub('sub_ebn2', c, 'starter'); S.subs.get('sub_ebn2').created = 2e9; await changed(c); await mailed('ebn'); gotPaid('in_ebn'); await check(); m = await mailed('ebn');
    ok('an old bill that is paid once they are on a new plan: nothing untrue about that plan', planOf('ebn') === 'starter' && has(m, /refund the plan part/i) === 1 && has(m, /The plan is not on/) === 0, list(m));
});
await part('cancelling while a payment is overdue', async () => {
    const is = (id) => S.invoices.get(id).status, subOf = (id) => S.subs.get('sub_' + id), has = (l, re) => l.filter(m => re.test(m.subject + m.html)).length, list = (l) => JSON.stringify(l.map(m => m.subject + ' ' + m.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')));
    const cancel = (id) => call(id, 'POST', '/api/billing/cancel', {}), ended = (id) => subOf(id).status === 'canceled' && planOf(id) === 'free';
    // On Pro. The month before was paid, and this one's bill is open
    const overdue = async (id, over = {}) => {
        const c = await joined(id); sub('sub_' + id, c, 'pro'); const end = subOf(id).items.data[0].current_period_end;
        bill1('in0_' + id, 'sub_' + id, 'paid', 'subscription_create', { lines: { data: [planLine(end - 30 * 86400)], has_more: false } }); gotPaid('in0_' + id, Date.now() - 31 * DAY); await changed(c);
        subOf(id).status = 'past_due'; bill1('in_' + id, 'sub_' + id, 'open', 'subscription_cycle', over); await changed(c); await mailed(id); return c;
    };
    let st, j, m, c, b;
    await overdue('od1'); b = await bill('od1');
    ok('the page is told that cancelling ends the plan now', b.cancel === 'now', JSON.stringify(b));
    [st, j] = await cancel('od1'); m = await mailed('od1');
    ok('it ends the plan, cancels the bill, and tells BytesFX once', st === 200 && j.ended === true && j.bill === 'void' && ended('od1') && is('in_od1') === 'void' && m.length === 1 && /ended/i.test(m[0].subject) && /with a payment overdue/.test(m[0].html), st + JSON.stringify(j) + list(m));
    ok('and to look, before billing it again, at other work that was waiting', has(m, /look in Stripe whether it has been billed/) === 1 && has(m, /not billed by itself/) === 0, list(m));
    b = await bill('od1'); ok('nothing about cancelling is sent once it has ended', !b.subscribed && !('cancel' in b), JSON.stringify(b));
    [st, j] = await cancel('od1'); ok('pressed again, it says the same', st === 200 && j.ended && j.bill === 'void' && (await mailed('od1')).length === 0, st + JSON.stringify(j));

    // Who may, and when
    ok('refused: an admin', (await cancel('admin'))[0] === 403); ok('refused: signed out', (await cancel(''))[0] === 401);
    client('od2'); [st] = await cancel('od2'); ok('refused: a client with no billing', st === 409, st);
    c = await joined('od3'); sub('sub_od3', c, 'pro'); await changed(c); [st] = await cancel('od3');
    ok('refused with nothing overdue: the plan stays until the month ends', st === 409 && subOf('od3').status === 'active' && planOf('od3') === 'pro' && !('cancel' in await bill('od3')), st);
    env = { ...ON, PAYMENTS: 'off' }; [st] = await cancel('od3'); env = ON; ok('refused without payments: nothing is claimed', st === 409, st);
    await overdue('od4'); env = { ...ON, STRIPE_WEBHOOK_SECRET: '' }; [st, j] = await cancel('od4'); env = ON;
    ok('a subscriber can cancel while nothing is sold', st === 200 && ended('od4'), st + JSON.stringify(j));

    // The month is paid, and something else is overdue
    await overdue('od5'); gotPaid('in_od5'); bill1('in_up5', 'sub_od5', 'open', 'subscription_update', { lines: { data: [moveLine(subOf('od5').items.data[0].current_period_end)], has_more: false } });
    b = await bill('od5'); [st] = await cancel('od5'); const [p5, , f5] = await portalFor('od5', { plan: 'free' });
    ok('with only an upgrade unpaid, they keep the month: Stripe\'s page cancels it', b.cancel === 'later' && st === 409 && subOf('od5').status === 'past_due' && p5 === 200 && f5[0]?.['flow_data[type]'] === 'subscription_cancel', b.cancel + st + p5 + JSON.stringify(f5));
    await overdue('od6'); bill1('in_up6', 'sub_od6', 'paid', 'subscription_update', { lines: { data: [moveLine(subOf('od6').items.data[0].current_period_end)], has_more: false } }); ok('a paid upgrade doesn\'t make the month paid', (await bill('od6')).cancel === 'now');
    // A booked move has started: whatever Stripe calls that bill, the month is not paid
    await overdue('od7', { billing_reason: 'subscription_update' }); [st] = await cancel('od7'); ok('the month\'s bill is known by the month it is for', st === 200 && ended('od7'), st);
    c = await overdue('od8'); subOf('od8').schedule = 'sched_od8'; S.schedules.set('sched_od8', { id: 'sched_od8', current_phase: { start_date: 1, end_date: 2 }, phases: [{ start_date: 2, items: [{ price: S.prices.starter }] }] }); await changed(c);
    b = await bill('od8'); [st] = await cancel('od8'); ok('a booked smaller plan is no obstacle', b.next?.plan === 'starter' && b.cancel === 'now' && st === 200 && ended('od8'), JSON.stringify(b.next) + b.cancel + st);
    c = await overdue('od9'); subOf('od9').cancel_at_period_end = true; await changed(c); [st] = await cancel('od9'); ok('nor is an end date', st === 200 && ended('od9'), st);

    // Two plans at once, and other work
    c = await overdue('oda'); sub('sub_oda2', c, 'starter'); await changed(c); b = await bill('oda'); [st, j] = await cancel('oda');
    const [pa, , fa] = await portalFor('oda', { plan: 'free' });
    c = await joined('odb'); sub('sub_odb1', c, 'starter'); await changed(c); sub('sub_odb', c, 'pro', 'past_due'); subOf('odb').created = 2e9; bill1('in_odb', 'sub_odb'); await changed(c); b = await bill('odb'); const [sb, jb] = await cancel('odb'), [pb, , fb] = await portalFor('odb', { plan: 'free' });
    ok('with two plans at once nothing is ended', b.beside === 'plans' && sb === 409 && jb.beside === 'plans' && pb === 409 && !fb.length && subOf('odb').status === 'past_due' && S.subs.get('sub_odb1').status === 'active' && subOf('oda').status === 'past_due', JSON.stringify([b.cancel, sb, jb, pb, st, pa]));
    c = await overdue('odc'); other('sub_work_odc', c); [st, j] = await cancel('odc'); ok('a subscription for other work goes on', st === 200 && ended('odc') && S.subs.get('sub_work_odc').status === 'active', st);
    await overdue('odd', { lines: { data: [planLine(1), workLine()], has_more: false } }); [st, j] = await cancel('odd'); m = await mailed('odd');
    ok('other work on the bill: the plan ends and the bill stays', st === 200 && ended('odd') && is('in_odd') === 'open' && j.bill !== 'void' && has(m, /so it was not cancelled/) === 1, JSON.stringify(j) + list(m));

    // A payment at the same moment
    await overdue('ode'); S.gate = async x => { if (x.method === 'DELETE') { gotPaid('in_ode'); S.gate = null; } }; [st, j] = await cancel('ode'); S.gate = null; const againE = await cancel('ode'); m = await mailed('ode');
    ok('paid as the plan ends: the client and BytesFX are both told', j.ended && j.bill === 'paid' && againE[1].bill === 'paid' && has(m, /refund the plan part/i) === 1, JSON.stringify([j, againE]) + list(m));
    await overdue('odf'); S.gate = async x => { if (x.path === '/invoices/in_odf/void') gotPaid('in_odf'); }; [st, j] = await cancel('odf'); S.gate = null; m = await mailed('odf');
    ok('also when it is paid just before its bill is cancelled', j.ended && j.bill === 'paid' && has(m, /refund the plan part/i) === 1, JSON.stringify(j) + list(m));
    c = await overdue('odg'); S.gate = async x => { if (x.path === '/subscriptions') { S.gate = null; gotPaid('in_odg'); subOf('odg').status = 'active'; } }; [st, j] = await cancel('odg'); S.gate = null;
    ok('paid before we look: the plan stays', st === 409 && subOf('odg').status === 'active' && planOf('odg') === 'pro', st + JSON.stringify(j));

    // Stripe's own message about the end comes first, and is still busy with the bill when the client is answered
    const messageFirst = async (id, meanwhile) => {
        const c = await overdue(id); let message, atBill; const busy = new Promise(r => { atBill = r; }), from = S.calls.length;
        S.gate = async x => {
            if (x.path === '/subscriptions' && subOf(id).status === 'canceled' && !message) { message = changed(c); await busy; }
            if (x.path === `/invoices/in_${id}/void`) { atBill(); await new Promise(r => setTimeout(r, 1000)); meanwhile?.(); }
        };
        const [st, j] = await cancel(id); await message; S.gate = null;
        return { st, j, m: await mailed(id), voids: S.calls.slice(from).filter(x => x.path === `/invoices/in_${id}/void`).length };
    };
    let mf = await messageFirst('omf1');
    ok('Stripe\'s message is first: the answer still says that the bill is cancelled, and it is cancelled once', mf.st === 200 && mf.j.ended && mf.j.bill === 'void' && mf.voids === 1 && mf.m.length === 1, JSON.stringify(mf.j) + mf.voids + list(mf.m));
    mf = await messageFirst('omf2', () => gotPaid('in_omf2'));
    ok('and so if it was paid meanwhile', mf.st === 200 && mf.j.bill === 'paid' && has(mf.m, /refund the plan part/i) === 1, JSON.stringify(mf.j) + list(mf.m));

    // Stripe fails
    await overdue('odh'); S.fail = x => x.path === '/invoices'; b = await bill('odh'); [st, j] = await cancel('odh'); const [ph, , fh] = await portalFor('odh', { plan: 'free' }); S.fail = null; m = await mailed('odh');
    ok('bills that can\'t be read: nothing is ended, and Stripe\'s own page can still cancel. The key is told of, a moment without an answer is not', b.show && b.cancel === '' && st === 502 && /Nothing has been cancelled/.test(j.error) && subOf('odh').status === 'past_due' && ph === 200 && fh[0]?.['flow_data[type]'] === 'subscription_cancel' && m.length === 0, JSON.stringify([b.cancel, st, j, ph]) + list(m));
    S.refuse = x => x.path === '/invoices'; b = await bill('odh'); await bill('odh'); S.refuse = null; m = await mailed('odh');
    ok('a key that may not read them is told of once', b.cancel === '' && m.length === 1 && /bills/i.test(m[0].html), b.cancel + list(m));
    await overdue('odi'); S.lost = x => x.method === 'DELETE'; [st, j] = await cancel('odi'); S.lost = null; m = await mailed('odi');
    ok('an answer that is lost after the end still counts as ended', st === 200 && j.ended && ended('odi') && is('in_odi') === 'void' && m.length === 1, st + JSON.stringify(j) + list(m));
    await overdue('odj'); S.fail = x => x.method === 'DELETE'; [st, j] = await cancel('odj'); S.fail = null; m = await mailed('odj');
    ok('no answer: it never says that nothing was cancelled', st === 502 && /couldn't confirm/.test(j.error) && !/Nothing/.test(j.error) && subOf('odj').status === 'past_due', st + JSON.stringify(j) + list(m));
    [st] = await cancel('odj'); ok('and they can press again', st === 200 && ended('odj'), st);
    await overdue('odk'); S.refuse = x => x.method === 'DELETE'; [st, j] = await cancel('odk'); S.refuse = null; m = await mailed('odk');
    ok('refused by Stripe: that nothing was cancelled, whom to ask, and BytesFX is told', st === 502 && /Nothing has been cancelled/.test(j.error) && /contact us/i.test(j.error) && has(m, /tried to cancel/) === 1, st + JSON.stringify(j) + list(m));
    await overdue('odl'); S.fail = x => x.path === '/subscriptions' && subOf('odl').status === 'canceled'; [st, j] = await cancel('odl'); S.fail = null;
    const cl = row('odl').customer_id; await hook('customer.subscription.deleted', { customer: cl });
    ok('a fault after the end: still ended, and Stripe\'s message finishes it', st === 200 && j.ended && ended('odl') && is('in_odl') === 'void', st + JSON.stringify(j) + is('in_odl'));
    await overdue('odm'); S.gate = x => x.path === '/invoices' ? new Promise(r => setTimeout(r, 4000)) : undefined; const t0 = Date.now(); b = await bill('odm'); const ms = Date.now() - t0; S.gate = null;
    ok('slow bills hold the page up for 3 seconds at most', b.show && b.cancel === '' && ms < 3700, ms);
    await overdue('odn'); S.calls.length = 0; for (let i = 0; i < 45; i++) b = await bill('odn');
    ok('reloading asks Stripe no more than 30 times in 10 minutes', S.calls.filter(x => x.path === '/invoices').length <= 30 && b.cancel === '', S.calls.length);

    // Two at once
    c = await overdue('odo'); const all = await Promise.all([cancel('odo'), cancel('odo'), changed(c), bill('odo', '?check=1')]); m = await mailed('odo');
    ok('two presses, a message and a look at once: ended once, one email', all[0][1].ended && all[1][1].ended && ended('odo') && is('in_odo') === 'void' && m.length === 1, JSON.stringify(all.slice(0, 2)) + list(m));
    await overdue('odp'); const both = await Promise.all([cancel('odp'), remove('odp')]); ok('pressed as an admin deletes them: nothing is left to pay', both[1][0] === 200 && !row('odp') && is('in_odp') === 'void' && subOf('odp').status === 'canceled', JSON.stringify(both));
    await overdue('odq'); let kept = 0; const wait = ctx.waitUntil; ctx.waitUntil = (p) => { kept++; return p; }; await cancel('odq'); ctx.waitUntil = wait; ok('a closed tab doesn\'t stop it', kept > 0);

    // An old tab still leads to Stripe's page, which would name the end of the month
    await overdue('odr'); const [pr, jr, fr] = await portalFor('odr', { plan: 'free' }); ok('a page that didn\'t know it is told what cancelling does, so that it can offer that', pr === 409 && jr.cancel === 'now' && /ends your plan now/.test(jr.error) && !fr.length, pr + JSON.stringify(jr));
    ok('Manage billing is as it was', (await portalFor('odr'))[0] === 200);
    // Told to BytesFX
    c = await overdue('ods'); subOf('ods').cancel_at_period_end = true; await changed(c); m = await mailed('ods'); const first = has(m, /bill for a change of plan/); gotPaid('in_ods'); subOf('ods').status = 'active'; await changed(c); m = await mailed('ods');
    ok('charged after a cancellation on Stripe\'s page: BytesFX is told that they had cancelled', first === 1 && has(m, /They had cancelled/) === 1, first + list(m));

    // The rule that all of this rests on: a voided bill can switch the subscription on again, so it has to be over by then
    await overdue('oe1'); S.calls.length = 0; await cancel('oe1');
    const at = (match) => S.calls.findIndex(match), del = S.calls.filter(x => x.method === 'DELETE');
    ok('the plan is ended before its bill is cancelled, and nothing is charged or credited for it', at(x => x.method === 'DELETE') >= 0 && at(x => x.method === 'DELETE') < at(x => /\/void$/.test(x.path)) && del.length === 1 && !Object.keys(del[0].query).length && !Object.keys(del[0].form).length, JSON.stringify(S.calls.map(x => x.method + x.path)));
    await overdue('oe2'); let looks = 0; S.gate = async x => { if (x.path === '/subscriptions' && ++looks === 2) { gotPaid('in_oe2'); subOf('oe2').status = 'active'; } }; [st] = await cancel('oe2'); S.gate = null;
    ok('paid between our two looks: the plan stays', st === 409 && subOf('oe2').status === 'active' && looks === 2, st + ' ' + looks);
    // What is said about the money is about this month's bill
    await overdue('oe3'); const end3 = subOf('oe3').items.data[0].current_period_end; bill1('in_up3', 'sub_oe3', 'paid', 'subscription_update', { lines: { data: [moveLine(end3)], has_more: false } }); gotPaid('in_up3'); [st, j] = await cancel('oe3');
    ok('an older bill for a move, paid just before: no refund of the month is promised', j.ended && j.bill === 'void', JSON.stringify(j));
    c = await overdue('oe4'); gotPaid('in_oe4', Date.now() - 3600000); bill1('in_up4', 'sub_oe4', 'void', 'subscription_update', { lines: { data: [moveLine(1)], has_more: false } }); Object.assign(subOf('oe4'), { status: 'canceled', ended_at: Math.floor(Date.now() / 1000) }); [st, j] = await cancel('oe4');
    ok('the month was paid, and another bill is void: nothing is said about the month', j.ended && j.bill === '', JSON.stringify(j));
    await overdue('oe5', { lines: { data: [planLine(end3 + 9), workLine()], has_more: false } }); [st, j] = await cancel('oe5');
    ok('other work on the month\'s bill: the page is told that it stays', j.ended && j.bill === 'mixed' && is('in_oe5') === 'open', JSON.stringify(j));
    // A plan that shares its subscription with other monthly work
    c = await overdue('oe6'); subOf('oe6').items.data.push({ id: 'si_seo', current_period_end: 1, price: price('seo', 20000, { id: 'price_seo', metadata: {} }) }); b = await bill('oe6', '?check=1'); [st, j] = await cancel('oe6'); const [p6, j6, f6] = await portalFor('oe6', { plan: 'free' });
    ok('nor is other monthly work ended with the plan by a page that didn\'t say so', b.beside === 'work' && st === 409 && j.beside === 'work' && p6 === 409 && j6.beside === 'work' && !f6.length && subOf('oe6').status === 'past_due', JSON.stringify([b.cancel, st, j, p6, j6]));
    // Monthly or yearly work that was on the plan's subscription, and was taken off it
    await overdue('oe9'); bill1('in_work9', 'sub_oe9', 'paid', 'subscription_update', { lines: { data: [planLine(end3 + 300 * 86400, 'price_seo', 'si_gone')], has_more: false } }); b = await bill('oe9'); [st, j] = await cancel('oe9');
    ok('a paid bill for other work doesn\'t make the month paid', b.cancel === 'now' && st === 200 && ended('oe9') && j.bill === 'void', b.cancel + st + JSON.stringify(j));
    // The upgrade kept the item on the subscription, or was made by taking it off and adding another
    for (const [id, item] of [['oea', 'si_sub_oea'], ['oeb', 'si_before']]) {
        await overdue(id); Object.assign(S.invoices.get('in_' + id), { lines: { data: [planLine(subOf(id).items.data[0].current_period_end, 'price_starter', item)], has_more: false } }); gotPaid('in_' + id); [st] = await cancel(id);
        ok(`the month paid at the smaller plan's price, before an upgrade, is still paid (${item})`, (await bill(id)).cancel === 'later' && st === 409 && subOf(id).status === 'past_due', st);
    }
    // Limits and faults
    await overdue('oe7'); putFails = k => k.startsWith('rl:billing-check'); const [s7, b7] = await call('oe7', 'GET', '/api/billing'); putFails = null;
    ok('a limit that can\'t be counted doesn\'t take the page away', s7 === 200 && b7.cancel === 'now', s7);
    await overdue('oe8'); S.refuse = x => x.method === 'DELETE' ? 429 : 0; [st, j] = await cancel('oe8'); S.refuse = null; m = await mailed('oe8');
    ok('too many requests at Stripe is not a refusal', st === 502 && /couldn't confirm/.test(j.error) && m.length === 0, st + JSON.stringify(j) + list(m));
    for (let i = 0; i < 21; i++) [st] = await cancel('od3');
    ok('20 tries in 10 minutes', st === 429, st);
    let waits = 0; const before = ctx.waitUntil; ctx.waitUntil = (p) => { waits++; return p; }; await bill('oe8'); ctx.waitUntil = before; ok('a slow look goes on after the answer', waits === 1, waits);
});
// Every client with a running plan can cancel: with a smaller plan booked, with other monthly work on the subscription, and
// with two plans. The last two, and a plan that was taken off a subscription, are only ever made by BytesFX in Stripe
await part('cancelling from every kind of subscription', async () => {
    const is = (id) => S.invoices.get(id).status, get = (id) => S.subs.get('sub_' + id), has = (l, re) => l.filter(m => re.test(m.subject + ' ' + m.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '))).length, list = (l) => JSON.stringify(l.map(m => m.subject + ' ' + m.html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')));
    const cancel = (id, body = {}) => call(id, 'POST', '/api/billing/cancel', body), isFlow = (f, id) => f.length === 1 && f[0]['flow_data[type]'] === 'subscription_cancel' && f[0]['flow_data[subscription_cancel][subscription]'] === id;
    const end = Math.floor((now + 30 * DAY) / 1000), work = (id = 'si_seo') => ({ id, current_period_end: end, price: price('seo', 20000, { id: 'price_seo', lookup_key: null, metadata: {} }) });
    const start = async (id, plan = 'pro') => { const c = await joined(id); sub('sub_' + id, c, plan); await changed(c); await mailed(id); return [c, get(id)]; };
    const due = async (id, c, over = {}) => { get(id).status = 'past_due'; bill1('in_' + id, 'sub_' + id, 'open', 'subscription_cycle', over); await changed(c); return mailed(id); };
    const second = async (id, c, plan = 'starter', over = {}) => { sub(`sub_${id}2`, c, plan); Object.assign(get(id + '2'), { created: 2e9, ...over }); await changed(c); };
    const finish = (s) => Object.assign(s, { status: 'canceled', ended_at: Math.floor(Date.now() / 1000) });
    let c, s, m, b, st, j, f;

    // A smaller plan is booked
    [c, s] = await start('ca1'); s.schedule = 'sched_ca1'; S.schedules.set('sched_ca1', { id: 'sched_ca1', current_phase: { start_date: 1, end_date: 2 }, phases: [{ start_date: 2, items: [{ price: S.prices.starter }] }] }); await changed(c);
    b = await bill('ca1'); [st, , f] = await portalFor('ca1', { plan: 'free', beside: '' });
    ok('with a smaller plan booked, Stripe\'s cancel page opens', b.next?.plan === 'starter' && b.beside === '' && st === 200 && isFlow(f, 'sub_ca1'), JSON.stringify([b.next, b.beside, st, f]));
    [st, , f] = await portalFor('ca1', { plan: 'business' }); ok('but not the page for another paid plan', st === 200 && !f[0]['flow_data[type]'], JSON.stringify(f));

    // Other monthly work on the same subscription
    [c, s] = await start('ca2'); s.items.data.push(work()); await changed(c); m = await mailed('ca2'); b = await bill('ca2');
    ok('the page knows that other work is billed with the plan, and BytesFX is asked to move it', b.beside === 'work' && m.length === 1 && has(m, /to a subscription of its own/i) === 1, b.beside + list(m));
    db.prepare("DELETE FROM billing_notices WHERE client_id = 'ca2'").run(); await changed(c); await check(); ok('once, also when what was sent is forgotten', (await mailed('ca2')).length === 0);
    [st, j, f] = await portalFor('ca2', { plan: 'free' });
    ok('a page that didn\'t say so is told, and nothing is opened', st === 409 && j.beside === 'work' && j.status === 'active' && /other work/.test(j.error) && !f.length, st + JSON.stringify(j));
    [st, , f] = await portalFor('ca2', { plan: 'free', beside: 'work' }); ok('one that did opens Stripe\'s cancel page', st === 200 && isFlow(f, 'sub_ca2'), st + JSON.stringify(f));
    s.cancel_at = end; await changed(c); m = await mailed('ca2');
    ok('BytesFX hears at the cancellation that the other work stops with it, and what to do', m.length === 1 && has(m, /other monthly work .* stops on the same day/) === 1 && has(m, /starts on that day/) === 1, list(m));
    s.cancel_at = null; await changed(c); m = await mailed('ca2'); ok('and if they stay after all, to look for a second subscription', m.length === 1 && has(m, /end one of the two/) === 1, list(m));
    [c, s] = await start('ca3'); s.items.data.push(work()); await changed(c); await due('ca3', c, { lines: { data: [planLine(end, 'price_pro', 'si_sub_ca3'), planLine(end, 'price_seo', 'si_seo')], has_more: false } });
    [st, j] = await cancel('ca3'); ok('overdue: also refused to a page that didn\'t say so', st === 409 && j.beside === 'work' && j.cancel === 'now' && get('ca3').status === 'past_due', st + JSON.stringify(j));
    [st, j] = await cancel('ca3', { beside: 'work' }); m = await mailed('ca3');
    ok('then it ends now, the bill for both stays, and BytesFX is told of both', st === 200 && j.ended && j.bill === 'mixed' && planOf('ca3') === 'free' && is('in_ca3') === 'open' && has(m, /other work on it, and that has ended too/) === 1 && has(m, /so it was not cancelled/) === 1, st + JSON.stringify(j) + list(m));

    // Two plans
    [c, s] = await start('ca4'); await second('ca4', c); await mailed('ca4'); b = await bill('ca4');
    [st, j, f] = await portalFor('ca4', { plan: 'free' }); const r4 = await portalFor('ca4', { plan: 'free', beside: 'plans' });
    ok('two plans: which one is not guessed. Stripe\'s page with both opens', b.beside === 'plans' && st === 409 && j.beside === 'plans' && !f.length && r4[0] === 200 && r4[2].length === 1 && !r4[2][0]['flow_data[type]'], JSON.stringify([b.beside, st, j, r4]));
    s.items.data.push(work()); await changed(c); b = await bill('ca4'); get('ca42').items.data.push(work('si_seo2')); await changed(c); const both4 = (await bill('ca4')).beside; s.items.data.pop(); await changed(c);
    ok('it says which of them has other work on it', b.beside === 'plans:hidden' && both4 === 'plans:both' && (await bill('ca4')).beside === 'plans:shown', b.beside + both4);
    await mailed('ca4'); s.cancel_at = end; await changed(c); m = await mailed('ca4'); b = await bill('ca4');
    ok('the one that isn\'t shown is cancelled: BytesFX hears, and the shown one is cancelled like any other', b.beside === 'work' && m.length === 1 && has(m, /one of their two plans/i) === 1 && has(m, /other plan goes on/i) === 1 && !has(m, /They move to Free/), b.beside + list(m));
    db.prepare("DELETE FROM billing_notices WHERE client_id = 'ca4'").run(); await changed(c); m = await mailed('ca4'); ok('they are no longer said to pay twice', !has(m, /paying twice/), list(m));
    // The shown one, with its month unpaid
    [c, s] = await start('ca5', 'starter'); await second('ca5', c, 'pro', { status: 'past_due' }); bill1('in_ca52', 'sub_ca52'); await changed(c); b = await bill('ca5');
    [st, j] = await cancel('ca5', { beside: 'plans' }); ok('overdue: nothing is ended before they have chosen', b.beside === 'plans' && st === 409 && /two plans/.test(j.error) && get('ca52').status === 'past_due', st + JSON.stringify(j));
    get('ca52').cancel_at = end; await changed(c); await mailed('ca5'); const before = await bill('ca5'); [st, j] = await cancel('ca5', { beside: before.beside }); m = await mailed('ca5'); b = await bill('ca5');
    ok('once it has an end date it can be ended now', before.beside === 'plans' && before.cancel === 'now' && st === 200 && j.ended && j.bill === 'void' && get('ca52').status === 'canceled' && s.status === 'active' && planOf('ca5') === 'starter', JSON.stringify([before.beside, before.cancel, st, j]));
    ok('its bill is given up at once, and the page can tell that another plan is shown', is('in_ca52') === 'void' && !!b.mark && b.mark !== before.mark && !/sub_|cus_/.test(JSON.stringify(b)) && b.subscribed, is('in_ca52') + JSON.stringify([before.mark, b.mark]));
    ok('nobody is told that they are on Free', m.length > 0 && !has(m, /on Free|move to Free/), list(m));
    // One that isn't shown, with a payment overdue
    for (const [id, paid] of [['ca6', false], ['ca7', true]]) {
        [c, s] = await start(id); await second(id, c); s.items.data.push(work()); s.status = 'past_due'; bill1('in_' + id, 'sub_' + id, paid ? 'paid' : 'open'); if (paid) bill1(`in_up_${id}`, 'sub_' + id, 'open', 'subscription_update', { lines: { data: [moveLine(end)], has_more: false } }); await changed(c); await mailed(id);
        s.cancel_at = end; await changed(c); m = await mailed(id);
        ok(`cancelled on Stripe's page while overdue: BytesFX is asked to end it today only if its month is unpaid (${paid})`, m.length === 1 && has(m, /End it in Stripe today/) === (paid ? 0 : 1) && has(m, /other monthly work .* stops on the same day/) === 1, list(m));
    }
    finish(s); await changed(c); m = await mailed('ca7'); ok('it ends: BytesFX hears that the other work ended with it', planOf('ca7') === 'starter' && has(m, /other monthly work .* has ended too/) === 1, list(m));
    await changed(c); await check(); ok('and once', !has(await mailed('ca7'), /has ended too/));
    s = get('ca6'); finish(s); await changed(row('ca6').customer_id); ok('the bill of one that isn\'t shown is not left to the daily check (this one has other work on it)', is('in_ca6') === 'open' && has(await mailed('ca6'), /so it was not cancelled/) === 1);
    [c, s] = await start('ca8'); await second('ca8', c); s.status = 'past_due'; bill1('in_ca8', 'sub_ca8'); finish(s); await changed(c); ok('and one for the plan alone is cancelled', is('in_ca8') === 'void' && planOf('ca8') === 'starter', is('in_ca8'));

    // BytesFX takes the plan off a subscription by hand, and leaves the other work on it
    [c, s] = await start('ca9'); s.items.data.push(work()); await changed(c); s.items.data.shift(); await changed(c); m = await mailed('ca9'); b = await bill('ca9');
    ok('a plan taken off by hand: BytesFX is told what to do, and first to check', b.beside === 'gone' && has(m, /Check that no item on it is their plan/) === 1 && has(m, /End this subscription in Stripe/) === 1, b.beside + list(m));
    [st, j, f] = await portalFor('ca9', { plan: 'free', beside: 'gone' }); await due('ca9', c, { lines: { data: [planLine(end, 'price_seo', 'si_seo')], has_more: false } }); const r9 = await cancel('ca9', { beside: 'gone' });
    ok('the other work is never cancelled as if it were the plan', st === 409 && /contact us/i.test(j.error) && !f.length && r9[0] === 409 && /contact us/i.test(r9[1].error) && s.status === 'past_due' && is('in_ca9') === 'open', JSON.stringify([st, j, r9]));
    s.cancel_at = end; await changed(c); m = await mailed('ca9'); ok('cancelled on Stripe\'s page: BytesFX hears that the other work stops', has(m, /other monthly work .* stops on the same day/) === 1, list(m));
    finish(s); await changed(c); ok('it ends: they are on Free, and the bill for other work is not cancelled', planOf('ca9') === 'free' && is('in_ca9') === 'open' && has(await mailed('ca9'), /other work on it, and that has ended too/) === 1, planOf('ca9') + is('in_ca9'));
    [c, s] = await start('ca19'); s.items.data.push(work()); await changed(c); s.items.data.shift(); await changed(c); [st, , f] = await portalFor('ca19', { plan: 'business' });
    ok('nor is it turned into a larger plan', st === 200 && f.length === 1 && !f[0]['flow_data[type]'], JSON.stringify(f));
    // Two other works, and no plan
    [c, s] = await start('ca10'); s.items.data = [work(), work('si_ads')]; await changed(c); ok('also with more than one other work on it', (await bill('ca10')).beside === 'gone');
    // The plan is there, but its price was not marked
    [c, s] = await start('ca11'); s.items.data[0].price = price('bare', 7900, { id: 'price_bare11', lookup_key: null, metadata: {} }); await changed(c); b = await bill('ca11'); [st, , f] = await portalFor('ca11', { plan: 'free', beside: '' });
    await due('ca11', c, { lines: { data: [planLine(end, 'price_bare11', 'si_sub_ca11')], has_more: false } }); const r11 = await cancel('ca11', { beside: '' });
    ok('a plan whose new price names none is still their plan: they can cancel, and its bill goes', b.beside === '' && planOf('ca11') === 'free' && st === 200 && isFlow(f, 'sub_ca11') && r11[0] === 200 && r11[1].bill === 'void', JSON.stringify([b.beside, st, r11, is('in_ca11')]));
    // The plan is moved to a new subscription by hand
    [c, s] = await start('ca12'); s.metadata = { bytesfx_client_id: 'ca12' }; s.items.data.push(work()); await changed(c); s.items.data.shift(); await second('ca12', c, 'pro'); m = await mailed('ca12'); b = await bill('ca12');
    ok('the old subscription doesn\'t count as a second plan', b.beside === '' && row('ca12').subscription_id === 'sub_ca122' && !has(m, /paying twice/), b.beside + list(m));
    finish(get('ca122')); await changed(c); b = await bill('ca12'); ok('nor does it give them the plan for free when the new one ends', planOf('ca12') === 'free' && b.canBuy && s.status === 'active', planOf('ca12') + JSON.stringify(b));
    [c, s] = await start('ca13'); sub('sub_ca132', c, 'pro'); Object.assign(get('ca132'), { created: 2e9, metadata: { bytesfx_client_id: 'ca13' } }); get('ca132').items.data[0].price = price('bare', 7900, { id: 'price_bare13', lookup_key: null, metadata: {} }); await changed(c);
    ok('a newer one that names no plan is still told', has(await mailed('ca13'), /the price names no plan/) === 1 && (await bill('ca13')).beside === 'plans');

    // Found in the review of this code: a subscription that BytesFX changed by hand, beside another plan
    [c, s] = await start('cc1', 'starter'); await second('cc1', c, 'pro', { status: 'past_due' }); let t = get('cc12'); t.items.data.push(work()); bill1('in_cc12', 'sub_cc12'); await changed(c); await mailed('cc1');
    t.items.data.shift(); await changed(c); m = await mailed('cc1'); t.cancel_at = end; await changed(c); b = await bill('cc1'); [st, j] = await cancel('cc1', { beside: b.beside, mark: b.mark }); const old1 = await cancel('cc1', { beside: 'plans', mark: b.mark });
    ok('the plan is taken off one of two subscriptions: what is left on it is never ended as a plan', b.beside === 'gone' && st === 409 && old1[0] === 409 && t.status === 'past_due', JSON.stringify([b.beside, st, j, old1]));
    ok('and BytesFX is told that their other plan is what they get then', has(m, /End this subscription in Stripe/) === 1 && has(m, /plan of their other subscription/) === 1 && !has(m, /They then move to Free/), list(m));
    [c, s] = await start('cc2'); s.metadata = { bytesfx_client_id: 'cc2' }; s.items.data[0].price = price('bare', 7900, { id: 'price_bare_cc2', lookup_key: null, metadata: {} }); await changed(c); await mailed('cc2'); await second('cc2', c); m = await mailed('cc2'); await changed(c); await check();
    ok('an older subscription that no longer counts, and may still be their plan: BytesFX is told to look, once', has(m, /An older subscription of theirs still runs/) === 1 && !has(await mailed('cc2'), /An older subscription/), list(m));
    // The other plan isn't being paid
    [c, s] = await start('cc3', 'starter'); s.status = 'unpaid'; await second('cc3', c, 'pro'); await mailed('cc3'); t = get('cc32'); const before3 = (await bill('cc3')).beside; t.cancel_at = end; await changed(c); m = await mailed('cc3'); b = await bill('cc3');
    ok('two plans, and only the shown one is paid for: nobody is told that the other goes on', before3 === 'plans' && b.beside === '' && has(m, /They move to Free then/) === 1 && !has(m, /goes on/), before3 + b.beside + list(m));
    finish(t); await changed(c); m = await mailed('cc3'); ok('it ends: BytesFX hears that it has, and that the plan is off', planOf('cc3') === 'free' && has(m, /Subscription ended/) === 1 && has(m, /Plan switched off/) === 1, planOf('cc3') + list(m));
    [c, s] = await start('cc4', 'starter'); await second('cc4', c, 'pro'); await mailed('cc4'); s.status = 'past_due'; await changed(c); ok('(not told while it is hidden)', !has(await mailed('cc4'), /Payment failed/)); finish(get('cc42')); await changed(c); m = await mailed('cc4');
    ok('a payment that failed on the plan that takes over is told then', planOf('cc4') === 'starter' && has(m, /Payment failed/) === 1, planOf('cc4') + list(m));
    // Emails about the plan that isn't shown
    [c, s] = await start('cc5', 'starter'); await second('cc5', c, 'pro'); await mailed('cc5'); s.items.data.push(work()); await changed(c); m = await mailed('cc5'); ok('other work on the hidden plan: BytesFX is asked to move it', has(m, /to a subscription of its own/i) === 1, list(m));
    s.cancel_at = end; await changed(c); await mailed('cc5'); s.cancel_at = null; await changed(c); m = await mailed('cc5'); ok('they take the cancellation of the hidden plan back: told, with what to look at', m.length === 1 && has(m, /Staying after all/) === 1 && has(m, /end one of the two/) === 1, list(m));
    get('cc52').cancel_at = end; await changed(c); await mailed('cc5'); s.cancel_at = end; await changed(c); m = await mailed('cc5'); b = await bill('cc5'); ok('both are cancelled for the same day: nothing goes on', b.beside === '' && m.length === 1 && !has(m, /plan goes on/), b.beside + list(m));
    s.cancel_at = end + 10 * 86400; await changed(c); ok('one that ends later does, until then', (await bill('cc5')).beside === 'plans:hidden');
    [c, s] = await start('cc6', 'starter'); await second('cc6', c, 'pro'); s.status = 'past_due'; await changed(c); await mailed('cc6'); s.cancel_at = end; S.fail = x => x.path === '/invoices'; await changed(c); S.fail = null; m = await mailed('cc6');
    ok('whether the month is paid can\'t be read: BytesFX is asked to look', has(m, /Look in Stripe whether this month is paid/) === 1, list(m));
    // What can't be known
    [c, s] = await start('cc7'); s.items.data[0].price = price('bare', 7900, { id: 'price_bare_cc7', lookup_key: null, metadata: {} }); db.prepare("UPDATE billing SET item_id = NULL WHERE client_id = 'cc7'").run(); s.status = 'past_due'; bill1('in_cc7', 'sub_cc7', 'open', 'subscription_cycle', { lines: { data: [planLine(end, 'price_bare_cc7', 'si_sub_cc7')], has_more: false } }); finish(s); await changed(c); m = await mailed('cc7');
    ok('nothing says whether the bill is for a plan: it stays, and BytesFX is told', is('in_cc7') === 'open' && has(m, /so it was not cancelled/) === 1, is('in_cc7') + list(m));
    [c, s] = await start('cc8'); s.items.data.push(work()); await changed(c); s.items.data.shift(); await changed(c); S.fail = x => x.path === '/subscriptions'; [st, j, f] = await portalFor('cc8', { plan: 'free', beside: '' }); S.fail = null; ok('Stripe can\'t be asked: what was last known keeps the other work safe', st === 409 && j.beside === 'gone' && !f.length, st + JSON.stringify(j));
    s.status = 'unpaid'; await changed(c); db.prepare("DELETE FROM billing_notices WHERE client_id = 'cc8'").run(); await changed(c); m = await mailed('cc8'); ok('it is not paid either: nobody is said to still have the plan', has(m, /Check that no item on it is their plan/) === 1 && !has(m, /still have it here/), list(m));
    [c, s] = await start('cc9'); S.subs.delete('sub_cc9'); [st, , f] = await portalFor('cc9', { plan: 'free', beside: '' }); ok('Stripe\'s answer lacks their subscription: its page still opens', st === 200 && f.length === 1, st);

    // Found in the second review
    [c, s] = await start('cd1', 'starter'); await second('cd1', c, 'pro'); t = get('cd12'); t.items.data.push(work()); await changed(c); t.items.data.shift(); await changed(c); await mailed('cd1'); t.cancel_at = end; await changed(c); m = await mailed('cd1');
    ok('what was left of a plan is cancelled, and their other plan goes on: nobody says that they move to Free', has(m, /Their other plan goes on/) === 1 && !has(m, /move to Free/), list(m));
    t.cancel_at = null; await changed(c); await mailed('cd1'); s.cancel_at = end; await changed(c); m = await mailed('cd1'); ok('the other way round, no plan goes on', m.length === 1 && !has(m, /plan goes on/), list(m));
    [c, s] = await start('cd2', 'starter'); await second('cd2', c, 'pro'); await mailed('cd2'); get('cd22').cancel_at = end; await changed(c); m = await mailed('cd2'); ok('the shown one of two is cancelled: the other goes on', has(m, /Their other plan goes on/) === 1 && !has(m, /move to Free/), list(m));
    s.cancel_at = end + 43200; await changed(c); ok('one that ends within a day of it doesn\'t go on', (await bill('cd2')).beside === '');
    [c, s] = await start('cd3', 'starter'); s.status = 'unpaid'; await second('cd3', c, 'pro', { status: 'unpaid' }); await mailed('cd3'); s.cancel_at = end; await changed(c); m = await mailed('cd3'); ok('one of two is cancelled and neither is paid for: nothing goes on', m.length === 1 && !has(m, /goes on/), list(m));
    [c, s] = await start('cd4'); S.subs.delete('sub_cd4'); db.prepare("UPDATE billing SET status = 'past_due' WHERE client_id = 'cd4'").run(); [st, j] = await cancel('cd4'); ok('Stripe\'s answer lacks the subscription: try again, not a fault of ours', [502, 503].includes(st) && /try again/i.test(j.error), st + JSON.stringify(j));
    // An older one that no longer counts
    [c, s] = await start('cd5'); s.items.data[0].price = price('bare', 7900, { id: 'price_bare_cd5', lookup_key: null, metadata: {} }); await changed(c); await mailed('cd5'); await second('cd5', c); ok('an older subscription without our mark, but told of before: told', has(await mailed('cd5'), /An older subscription of theirs still runs/) === 1);
    db.prepare("DELETE FROM billing_notices WHERE client_id = 'cd5'").run(); get('cd52').cancel_at = end; await changed(c); s.status = 'past_due'; await changed(c); get('cd52').cancel_at = null; await changed(c); ok('and not again with other news, also when what was sent is forgotten', !has(await mailed('cd5'), /older subscription/));
    for (let i = 3; i < 8; i++) { finish(get('cd5' + (i - 1))); sub('sub_cd5' + i, c, 'starter'); get('cd5' + i).created = 2e9 + i; await changed(c); } await mailed('cd5'); db.prepare("DELETE FROM billing_notices WHERE client_id = 'cd5'").run(); get('cd57').cancel_at = end; await changed(c); ok('nor after they bought again and again', !has(await mailed('cd5'), /older subscription/));
    finish(s); await changed(c); m = await mailed('cd5'); ok('it ends: that is said, and not that it was a plan of theirs', has(m, /An older subscription of theirs has ended/) === 1 && !has(m, /two plans/), list(m));
    c = await joined('cd6'); sub('sub_cd6', c, 'pro'); s = get('cd6'); s.metadata = { bytesfx_client_id: 'cd6' }; s.items.data[0].price = price('bare', 7900, { id: 'price_bare_cd6', lookup_key: null, metadata: {} }); await second('cd6', c); ok('one with our mark that was never told of: told', has(await mailed('cd6'), /An older subscription of theirs still runs/) === 1);
    [c, s] = await start('cd7', 'pro'); s.created = 2e9 + 5; sub('sub_cd72', c, 'starter', 'past_due'); await changed(c); await mailed('cd7'); finish(s); await changed(c); m = await mailed('cd7'); ok('a hidden plan that was overdue from the start: its failed payment is told when it takes over', has(m, /Payment failed/) === 1, list(m));
    [c, s] = await start('cd8', 'starter'); s.status = 'unpaid'; await second('cd8', c, 'pro'); t = get('cd82'); t.items.data.push(work()); await changed(c); await mailed('cd8'); t.items.data.shift(); await changed(c); m = await mailed('cd8'); ok('a plan taken off, and the other isn\'t paid for: they move to Free', has(m, /They then move to Free/) === 1 && !has(m, /plan of their other/), list(m));
    // Slow
    [c, s] = await start('cd9'); S.gate = x => x.path === '/subscriptions' ? new Promise(r => setTimeout(r, 9000)) : undefined; const t9 = Date.now(); [st, , f] = await portalFor('cd9', { plan: 'free', beside: '' }); const took = Date.now() - t9; S.gate = null; ok('a slow look holds Stripe\'s page up for 4 seconds at most', st === 200 && isFlow(f, 'sub_cd9') && took < 4900, st + ' ' + took);

    // Another plan is cancelled already, and still runs
    for (const [id, over, says] of [['ce1', {}, 'ending'], ['ce2', { cancel_at: end + 20 * 86400 }, 'ending'], ['ce3', { items: 1 }, 'ending:shown']]) {
        [c, s] = await start(id, 'starter'); s.cancel_at = end - 5 * 86400; await changed(c); await second(id, c, 'pro', { status: 'past_due', ...(over.cancel_at && over) }); t = get(id + '2'); if (over.items) t.items.data.push(work()); bill1(`in_${id}2`, `sub_${id}2`); await changed(c); await mailed(id);
        b = await bill(id); const blind = await cancel(id, { mark: b.mark }), kept = t.status; [st, j] = await cancel(id, { beside: b.beside, mark: b.mark }); const after = await bill(id);
        ok(`the overdue one is ended, and they keep the other until it ends: the page is told so first (${says}, ${!!over.cancel_at})`, b.beside === says && b.cancel === 'now' && blind[0] === 409 && !/two plans/.test(blind[1].error) && kept === 'past_due' && st === 200 && j.ended && planOf(id) === 'starter' && after.subscribed && after.cancelAt > 0 && after.mark !== b.mark, JSON.stringify([b.beside, b.cancel, blind, st, j, after.plan]));
    }
    [c, s] = await start('ce4', 'starter'); s.cancel_at = end; s.status = 'unpaid'; await second('ce4', c, 'pro', { status: 'past_due' }); ok('not if that one gives them nothing', (await bill('ce4')).beside === '');

    // Every state with everything that can be beside it: what Stripe's page opens on, and whether our own button ends it
    const states = { active: 'flow', trialing: 'flow', unpaidMonth: 'now', paidMonth: 'flow', noAnswer: 'flow', unpaid: 'flow', paused: 'flow' }, odd = [];
    let n = 0;
    for (const beside of ['', 'work', 'plans', 'gone']) for (const [state, opens] of Object.entries(states)) {
        const id = 'cb' + ++n, overdue = ['unpaidMonth', 'paidMonth', 'noAnswer'].includes(state), status = overdue ? 'past_due' : state;
        [c, s] = await start(id);
        if (beside === 'plans') { sub(`sub_${id}0`, c, 'starter', status); get(id + '0').created = 1; }
        if (beside === 'work' || beside === 'gone') { s.items.data.push(work()); await changed(c); }
        if (beside === 'gone') s.items.data.shift();
        s.status = status; if (overdue) bill1('in_' + id, 'sub_' + id, state === 'paidMonth' ? 'paid' : 'open', 'subscription_cycle', { lines: { data: [planLine(end, 'price_pro', 'si_sub_' + id)], has_more: false } });
        await changed(c); S.fail = x => state === 'noAnswer' && x.path === '/invoices';
        const want = beside === 'gone' ? 'refused' : beside === 'plans' ? 'front' : opens, page = await bill(id);
        [st, j, f] = await portalFor(id, { plan: 'free', beside: page.beside, mark: page.mark });
        const got = st === 200 ? (f[0]['flow_data[type]'] ? 'flow' : 'front') : j.cancel === 'now' && !/contact us/i.test(j.error) ? 'now' : 'refused';
        const pressed = await cancel(id, { beside: page.beside, mark: page.mark }), again = await cancel(id, { beside: page.beside, mark: page.mark }); S.fail = null;
        const over = pressed[0] === 200 && again[0] === 200 && s.status === 'canceled', kept = pressed[0] >= 409 && again[0] >= 409 && s.status === status;
        if (page.beside !== beside || got !== want || !(want === 'now' ? over : kept)) odd.push([beside, state, page.beside, got, pressed, again, s.status]);
    }
    ok('each of the 28 states does what the design says, pressed once or twice', n === 28 && !odd.length, JSON.stringify(odd));

    // Stripe is asked again at every press
    [c, s] = await start('ca14'); S.fail = x => x.path === '/subscriptions'; [st, , f] = await portalFor('ca14', { plan: 'free', beside: '' }); S.fail = null; ok('a look that fails doesn\'t keep an ordinary client from Stripe\'s page', st === 200 && isFlow(f, 'sub_ca14'), st);
    s.status = 'past_due'; bill1('in_ca14', 'sub_ca14'); [st, j, f] = await portalFor('ca14', { plan: 'free', beside: '' });
    ok('overdue, and the page didn\'t know: it is told so', st === 409 && j.status === 'past_due' && j.cancel === 'now' && j.beside === '' && !f.length, st + JSON.stringify(j));
    S.fail = x => x.path === '/subscriptions'; b = await bill('ca14', '?check=1'); S.fail = null; ok('the page is told whether Stripe was asked', b.checked === false && (await bill('ca14', '?check=1')).checked === true && !(await bill('ca14')).checked, JSON.stringify(b.checked));
    [c, s] = await start('ca15'); s.status = 'trialing'; await changed(c); [st, , f] = await portalFor('ca15', { plan: 'free', beside: '' }); ok('on trial in Stripe: cancelled like any other', st === 200 && isFlow(f, 'sub_ca15'));
    [c, s] = await start('ca16'); s.items.data.push(work()); s.status = 'unpaid'; await changed(c); [st, j] = await portalFor('ca16', { plan: 'free', beside: '' }); const r16 = await portalFor('ca16', { plan: 'free', beside: 'work' });
    ok('switched off, with other work on it: said first, then Stripe\'s page', st === 409 && j.beside === 'work' && r16[0] === 200 && isFlow(r16[2], 'sub_ca16'), st + JSON.stringify([j, r16]));
    // The plan was moved to another subscription since the page was drawn, and that is not known here yet
    [c, s] = await start('ca17'); finish(s); sub('sub_ca172', c, 'starter'); get('ca172').created = 2e9; [st, j, f] = await portalFor('ca17', { plan: 'free', beside: '' }); ok('another subscription than the page showed: nothing is opened', st === 409 && !f.length, st + JSON.stringify(j));
    // Stripe's message takes over while our own button is still at work
    [c, s] = await start('ca18', 'starter'); await second('ca18', c, 'pro', { status: 'past_due', cancel_at: end }); bill1('in_ca182', 'sub_ca182'); await changed(c); b = await bill('ca18');
    const said = { beside: b.beside, mark: b.mark }, all = await Promise.all([cancel('ca18', said), cancel('ca18', said), changed(c), changed(c)]), late = await cancel('ca18', said); ok('two presses and two messages at once: ended once, bill given up, the other plan on. Pressed once more, it says the same', all[0][1].ended && all[1][1].ended && late[1].ended && late[1].bill === 'void' && get('ca182').status === 'canceled' && is('in_ca182') === 'void' && planOf('ca18') === 'starter' && s.status === 'active', JSON.stringify([all, late]));
    [st, j, f] = await portalFor('ca18', { plan: 'free', ...said, beside: '' }); ok('a page that still shows the plan that ended opens nothing for the other one', st === 409 && !f.length && s.status === 'active', st + JSON.stringify(j));
});
await part('only what changed is told', async () => {
    const c = await joined('only1'); sub('sub_only', c, 'pro'); const s = S.subs.get('sub_only');
    const step = async (over) => { Object.assign(s, over); await changed(c); return (await mailed('only1')).map(m => m.subject.replace(': only1', '')).join(' | '); };
    await step({}); await step({ status: 'past_due' });
    let m = await step({ cancel_at: 1900000000 });
    ok('a cancellation while a payment is overdue is only that', m === 'Subscription cancelled', m);
    m = await step({ cancel_at: 1900500000 });
    ok('another end date is told', m === 'Subscription cancelled', m);
    m = await step({ status: 'unpaid' });
    ok('a cancellation told before is not told again with other news', m === 'Plan switched off', m);
    m = await step({ status: 'active' });
    ok('a payment after Stripe stopped trying is told', m === 'Paid after all', m);
    await step({ cancel_at: null });
    // One message is about to write its news down when another, with newer news, overtakes it
    s.items.data[0].price = S.prices.starter;
    onRun = async (sql) => { if (/INTO billing_notices/.test(sql)) { onRun = null; s.items.data[0].price = S.prices.business; await changed(c); } };
    await changed(c); onRun = null;
    const told = (await mailed('only1')).map(x => x.html.match(/moved from (.+?)\./)?.[1]);
    ok('news that was overtaken is not told, only the newest', planOf('only1') === 'business' && told.join() === 'Pro to Business', planOf('only1') + ' ' + told);
    m = await step({});
    ok('and it leaves nothing to correct afterwards', m === '', m);
});
await part('news over several subscriptions and days', async () => {
    const list = (l) => l.map(m => m.subject).join(' | ');
    const c = await joined('older1'); sub('sub_a1', c, 'pro'); await changed(c); await mailed('older1');
    S.subs.get('sub_a1').cancel_at = 1900000000; await changed(c); await mailed('older1');
    sub('sub_b1', c, 'starter'); S.subs.get('sub_b1').created = 2e9; await changed(c);
    ok('(the newer one gives the plan)', planOf('older1') === 'starter' && /is on Starter/.test(list(await mailed('older1'))));
    db.prepare("DELETE FROM billing_notices WHERE client_id = 'older1'").run(); // months later
    S.subs.get('sub_b1').status = 'canceled'; await changed(c);
    let m = await mailed('older1');
    ok('back on an older subscription is told once, as that', planOf('older1') === 'pro' && m.length === 1 && /Plan changed: older1 is on Pro/.test(m[0].subject) && !/bought/.test(m[0].html), list(m));
    const c2 = await joined('noname1'); sub('sub_nn', c2, 'pro', 'past_due'); const s2 = S.subs.get('sub_nn');
    s2.metadata = { bytesfx_client_id: 'noname1' }; s2.items.data[0].price = price('pro', 7900, { id: 'price_bare', metadata: {} });
    await changed(c2); s2.status = 'active'; await changed(c2); m = await mailed('noname1');
    ok('no email has a gap where a plan should be', m.length > 0 && m.every(x => !/on \.|on $|undefined|null/.test(x.html.replace(/<[^>]+>/g, '\n') + x.subject)), JSON.stringify(m));
    // Stripe can't cancel, and sends the message again and again, while the emails go out
    const g = await joined('gone3'); await remove('gone3'); sub('sub_gone3', g, 'starter');
    const send = () => hook('checkout.session.completed', { customer: g, metadata: { bytesfx_client_id: 'gone3' } }).catch(() => 500);
    S.fail = x => x.method === 'DELETE'; m = [];
    for (let i = 0; i < 3; i++) { await send(); m.push(...await mailed('gone3')); }
    S.fail = null; await send(); await send(); m.push(...await mailed('gone3'));
    ok('a refund is asked for once, however often the message comes', m.length === 1 && S.subs.get('sub_gone3').status === 'canceled', m.length);
    ok('and only if they paid after they were deleted', /if they paid after/i.test(m[0]?.html || ''), m[0]?.html);
    // One client's settings can't be read, day after day
    db.prepare("DELETE FROM billing_notices WHERE key LIKE 'problem:%'").run();
    const bad = await joined('broken1'); sub('sub_br', bad, 'pro'); await changed(bad); await mailed('x');
    const get = KV.get, real = Date.now; let day = 0; const week = 7 * DAY, start = Math.ceil(real() / week) * week + 3600e3; m = [];
    KV.get = async (k) => { if (k === 'client:broken1') throw new Error('kv down'); return get(k); };
    for (; day < 3; day++) { Date.now = () => start + day * DAY; await check(); m.push(...await mailed('daily payment check')); }
    Date.now = real; KV.get = get;
    ok('a client who fails every day is named, once a week', m.length === 1 && /broken1/.test(m[0].html), m.length + (m[0]?.html || ''));
});
await part('the clean-up', async () => {
    const c = await joined('wait1'); sub('sub_w1', c, 'pro'); await changed(c);
    db.prepare("INSERT INTO billing_notices (key, client_id, ts, sent_at) VALUES ('sale:sub_long_ago', 'wait1', 1, 1)").run();
    db.prepare("UPDATE billing_notices SET ts = 1 WHERE client_id = 'wait1'").run();
    await check();
    ok('an email still waiting after 60 days is kept, and one that was sent goes', !db.prepare("SELECT 1 FROM billing_notices WHERE key = 'sale:sub_long_ago'").get() && (await mailed('wait1')).length === 1);
});
await part('a deleted client\'s notes', async () => {
    const c = await joined('tell8'); sub('sub_t8', c, 'pro'); await changed(c); await mailed('tell8');
    await remove('tell8');
    ok('go with the client', db.prepare("SELECT COUNT(*) n FROM billing_notices WHERE client_id = 'tell8'").get().n === 0);
});

// ── Practice ─────────────────────────────────────────────────────────────────
env = { ...ON, PAYMENTS: 'test', STRIPE_SECRET_KEY: TEST_KEY, STRIPE_TEST_CLIENTS: 'try1, try2' };
S.live = false;
for (const p of Object.values(S.prices)) p.livemode = false;
client('try2');
[st, j] = await buy('try2');
ok('in practice, a client on the list can buy', st === 200 && !!j.url, `${st} ${j.error}`);
const c4 = row('try2')?.customer_id;
sub('sub_t', c4, 'starter');
await changed(c4);
ok('and their plan switches on', planOf('try2') === 'starter');
const practice = await mailed('try2');
client('try1'); S.prices.pro.unit_amount = 1; await buy('try1', 'pro'); S.prices.pro.unit_amount = 7900;
const rehearsed = await mailed('Pro can');
ok('an email about practice says that it is', practice.length === 1 && /^\[Practice\]/.test(practice[0].subject) && practice[0].html.includes('dashboard.stripe.com/test/subscriptions/'), JSON.stringify(practice));
env = ON; S.live = true; S.calls.length = 0;
[st, j] = await call('try2', 'GET', '/api/billing');
ok('once live, practice subscriptions no longer count', st === 200 && j.subscribed === false && j.manage === false, JSON.stringify(j));
await check();
ok('and are not looked up', S.calls.length > 0 && !S.calls.some(c => c.query.customer === c4), S.calls.length);

// ── When the check runs, and what is deployed ────────────────────────────────
const at = async (hour, minute) => {
    const jobs = [];
    S.calls.length = 0;
    await mod.default.scheduled({ scheduledTime: Date.UTC(2027, 0, 5, hour, minute) }, env, { waitUntil: p => jobs.push(p) });
    await Promise.allSettled(jobs);
    return S.calls.length;
};
resetPrices();
db.prepare("DELETE FROM billing_notices WHERE key LIKE 'problem:1:%'").run();
client('real1'); S.prices.pro.unit_amount = 1; await buy('real1', 'pro'); resetPrices();
ok('a fault told in practice is told again when it is real', rehearsed.length === 1 && (await mailed('Pro can')).length === 1, rehearsed.length);
const nine = await joined('tell9'); sub('sub_t9', nine, 'pro'); await changed(nine);
await mailed('x'); sub('sub_t9b', nine, 'starter'); S.subs.get('sub_t9').status = 'canceled'; await changed(nine);
const before9 = S.mails.length; await at(12, 1);
ok('the every-minute job sends what is waiting', S.mails.slice(before9).some(m => m.html.includes('tell9')), S.mails.length - before9);
ok('the check runs once a day, at 03:07', await at(3, 7) > 0 && await at(4, 7) === 0 && await at(3, 8) === 0);
const { readFileSync } = await import('node:fs');
const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
// "on" is added here together with the go-live checklist
ok('the switch is one of off and test, and no Stripe key is in the config', /^PAYMENTS = "(off|test)"$/m.test(toml) && !/^\s*STRIPE_(SECRET_KEY|WEBHOOK_SECRET)\s*=/m.test(toml));
const cols = (sql) => { const d = new DatabaseSync(':memory:'); d.exec(sql); return JSON.stringify(d.prepare("SELECT name, type, \"notnull\" AS nn, dflt_value AS d, pk FROM pragma_table_info('billing')").all()); };
const inCode = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'billing'").get()?.sql;
// Columns added since are the worker's alone: it adds them to a table that lacks them, whoever made it
const later = "\nALTER TABLE billing ADD COLUMN next_plan TEXT; ALTER TABLE billing ADD COLUMN next_at INTEGER DEFAULT 0; ALTER TABLE billing ADD COLUMN checked_at INTEGER DEFAULT 0; ALTER TABLE billing ADD COLUMN told TEXT; ALTER TABLE billing ADD COLUMN item_id TEXT; ALTER TABLE billing ADD COLUMN beside TEXT;";
ok('the migration makes the same table as the worker, before the columns added since', !!inCode && cols(inCode) === cols(readFileSync(new URL('../../migrations/0008_billing.sql', import.meta.url), 'utf8') + later));
const tableOf = (sql, name) => { const d = new DatabaseSync(':memory:'); d.exec(sql); return JSON.stringify(d.prepare('SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info(?)').all(name)); };
const notesInCode = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'billing_notices'").get()?.sql;
let notesInFile = ''; try { notesInFile = readFileSync(new URL('../../migrations/0009_billing_notices.sql', import.meta.url), 'utf8'); } catch {}
ok('so does the one for the notices', !!notesInCode && !!notesInFile && tableOf(notesInCode, 'billing_notices') === tableOf(notesInFile, 'billing_notices'));
