// Taking payment through Stripe (src/stripe.js and the /api/billing routes), against a pretend Stripe that
// keeps its own customers, subscriptions and checkout sessions. Nothing here reaches the real one.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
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
const S = { calls: [], fail: null, before: null, gate: null, oldestFirst: false, live: true, customers: 0, subs: new Map(), sessions: new Map(), prices: {}, gone: new Set() };
const resetPrices = () => { S.prices = { starter: price('starter', 2900), pro: price('pro', 7900), business: price('business', 14900) }; };
resetPrices();
const sub = (id, customer, plan, status = 'active') => S.subs.set(id, {
    id, object: 'subscription', customer, status, created: S.subs.size + 1, livemode: S.live, cancel_at_period_end: false, cancel_at: null, metadata: {},
    items: { object: 'list', data: [{ id: `si_${id}`, current_period_end: Math.floor((now + 30 * DAY) / 1000), price: S.prices[plan] }] },
});
const J = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Request-Id': 'req_1' } });
const missing = (param) => J({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such thing', param } }, 404);
globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url)), method = init.method || 'GET', path = u.pathname.replace('/v1', '');
    if (u.host !== 'api.stripe.com') throw new Error('no network in tests: ' + url);
    const form = Object.fromEntries(new URLSearchParams(init.body ? String(init.body) : ''));
    const call = { method, path, query: Object.fromEntries(u.searchParams), form, headers: new Headers(init.headers) };
    S.calls.push(call);
    if (S.fail && S.fail(call)) return J({ error: { type: 'api_error', message: 'secret detail someone@example.com' } }, 500);
    if (S.gate) await S.gate(call);
    let m;
    if (method === 'GET' && path === '/prices') {
        const keys = u.searchParams.getAll('lookup_keys[]');
        return J({ object: 'list', data: Object.values(S.prices).filter(p => keys.includes(p.lookup_key) && p.active) });
    }
    if (method === 'POST' && path === '/customers') return J({ id: `cus_${++S.customers}`, object: 'customer' });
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
        if (!s) return missing('id');
        s.status = 'canceled';
        return J(s);
    }
    if (method === 'POST' && path === '/checkout/sessions') {
        const id = `cs_${S.sessions.size + 1}`;
        S.sessions.set(id, { id, status: 'open', customer: form.customer, url: `https://checkout.stripe.com/c/${id}` });
        return J(S.sessions.get(id));
    }
    if ((m = path.match(/^\/checkout\/sessions\/(\w+)(\/expire)?$/))) {
        const s = S.sessions.get(m[1]);
        if (!s) return missing('session');
        if (m[2]) {
            if (s.status !== 'open') return J({ error: { type: 'invalid_request_error', message: 'not open' } }, 400);
            s.status = 'expired';
        }
        return J(s);
    }
    if (method === 'POST' && path === '/billing_portal/sessions') return J({ id: 'bps_1', url: 'https://billing.stripe.com/p/session/x' });
    return missing('path');
};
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
        run: async () => { await onRun?.(sql); const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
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
    DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    ALLOWED_ORIGINS: 'https://web.bytesfx.com', FRONTEND_DASHBOARD_URL: 'https://web.bytesfx.com/dashboard/',
};
const ON = { ...base, PAYMENTS: 'on', STRIPE_SECRET_KEY: LIVE_KEY, STRIPE_WEBHOOK_SECRET: HOOK };
let env = base;
const ctx = { waitUntil: p => p };

const client = (id, plan = 'free', cfg = {}, trialEnds = 0) => {
    db.prepare('INSERT INTO crm_settings VALUES (?, ?, 0, ?, ?, ?)').run(id, 'ai', plan, trialEnds ? now - DAY : 0, trialEnds);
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
const buy = (id, plan = 'starter') => call(id, 'POST', '/api/billing/checkout', { plan });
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
[st] = await call('admin', 'POST', '/api/billing/checkout', { plan: 'starter' });
ok('refused: an admin has no plan to buy', st === 403, st);
[st] = await call('', 'POST', '/api/billing/checkout', { plan: 'starter' });
ok('refused: signed out', st === 401, st);
for (const p of ['free', 'enterprise', 'gold', undefined, '__proto__']) {
    [st] = await call('gate', 'POST', '/api/billing/checkout', { plan: p });
    ok(`refused: the plan "${p}"`, st === 400, st);
}
client('byhand', 'pro');
[st, j] = await buy('byhand', 'business');
ok('refused: a paid plan that BytesFX set by hand', st === 409 && planOf('byhand') === 'pro' && !S.calls.length, `${st} ${j.error}`);

// ── Checkout ─────────────────────────────────────────────────────────────────
[st, j] = await buy('gate', 'pro');
const first = made('POST', '/checkout/sessions')[0], cust = made('POST', '/customers')[0], f = first?.form || {};
ok('buying returns Stripe\'s page', st === 200 && j.url === 'https://checkout.stripe.com/c/cs_1', `${st} ${JSON.stringify(j)}`);
ok('the page sells one monthly subscription to that plan, by card', f.mode === 'subscription' && f['line_items[0][price]'] === 'price_pro' && f['line_items[0][quantity]'] === '1' && f['payment_method_types[0]'] === 'card', JSON.stringify(f));
ok('it belongs to the client who is signed in', f.client_reference_id === 'gate' && f.customer === row('gate')?.customer_id && cust?.form['metadata[client_id]'] === 'gate' && cust.form.email === 'o@gate.com', JSON.stringify(cust?.form));
ok('the terms must be accepted', f['consent_collection[terms_of_service]'] === 'required');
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
let crossed = 0;
// A client deleted while they are buying: whatever the timing, no page is left that could be paid
for (const [label, path, before] of [['a first purchase, before their customer is made', '/prices', false], ['a first purchase, as the page is made', '/checkout/sessions', false], ['a later purchase, as the page is made', '/checkout/sessions', true]]) {
    const id = `cross${++crossed}`;
    client(id);
    if (before) await buy(id);
    let go, there;
    const wait = new Promise(r => { go = r; }), arrived = new Promise(r => { there = r; });
    S.gate = async (c) => { if (c.path === path) { S.gate = null; there(); await wait; } };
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
    S.gate = async (c) => { if (c.path === '/checkout/sessions') { S.gate = null; there(); await wait; } };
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
ok('the message about the cancellation finds nothing to do during a delete', st === 200 && sent === 200 && lookups === 0 && !kv.has('client:burst') && !planOf('burst') && left.length === 1 && left[0].field === 'client', `${st} ${sent} ${lookups} ${JSON.stringify(left)}`);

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
ok('the check runs once a day, at 03:07', await at(3, 7) > 0 && await at(4, 7) === 0 && await at(3, 8) === 0);
const { readFileSync } = await import('node:fs');
const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
ok('the switch is one of off, test and on, and no Stripe key is in the config', /^PAYMENTS = "(off|test|on)"$/m.test(toml) && !/^\s*STRIPE_(SECRET_KEY|WEBHOOK_SECRET)\s*=/m.test(toml));
const cols = (sql) => { const d = new DatabaseSync(':memory:'); d.exec(sql); return JSON.stringify(d.prepare("SELECT name, type, \"notnull\" AS nn, dflt_value AS d, pk FROM pragma_table_info('billing')").all()); };
const inCode = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'billing'").get()?.sql;
ok('the migration makes the same table as the worker', !!inCode && cols(inCode) === cols(readFileSync(new URL('../../migrations/0008_billing.sql', import.meta.url), 'utf8')));
