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
const S = { calls: [], fail: null, before: null, gate: null, oldestFirst: false, live: true, customers: 0, subs: new Map(), sessions: new Map(), prices: {}, gone: new Set(), answers: new Map(), schedules: new Map() };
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
        S.sessions.set(id, { id, object: 'checkout.session', created: Math.floor(Date.now() / 1000), status: 'open', customer: form.customer, client_reference_id: form.client_reference_id, metadata: { bytesfx_client_id: form['metadata[bytesfx_client_id]'] }, url: `https://checkout.stripe.com/c/${id}` });
        return J(S.sessions.get(id));
    }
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
    // Read apart from the subscription: a key that may not read it answers 403
    if (method === 'GET' && (m = path.match(/^\/subscription_schedules\/(\w+)$/))) return S.schedules.has(m[1]) ? J(S.schedules.get(m[1])) : J({ error: { type: 'invalid_request_error', message: 'no permission' } }, 403);
    if (method === 'POST' && path === '/billing_portal/sessions' && S.portal?.(form)) return J({ error: { type: 'invalid_request_error', message: 'not allowed here' } }, 400);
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
    // Deleted long ago, and a chatbot made for the same id by an admin since
    client('reused'); await remove('reused');
    db.prepare("UPDATE settings_history SET ts = ? WHERE client_id = 'reused'").run(Date.now() - DAY);
    kv.set('client:reused', JSON.stringify({ mode: 'scripted' })); kv.set('mail:reused', '{}');
    await call('admin', 'POST', '/api/config', { clientId: 'reused', settings: { companyName: 'Again' } });
    ok('a chatbot made for an id that was deleted long ago is still saved', cfgOf('reused')?.companyName === 'Again' && kv.has('mail:reused'), kv.get('client:reused'));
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
    ok('but they can cancel', f[0]?.[FLOW] === 'subscription_cancel', JSON.stringify(f));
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
// Columns added since are the worker's alone: it adds them to a table that lacks them, whoever made it
const later = "\nALTER TABLE billing ADD COLUMN next_plan TEXT; ALTER TABLE billing ADD COLUMN next_at INTEGER DEFAULT 0;";
ok('the migration makes the same table as the worker, before the columns added since', !!inCode && cols(inCode) === cols(readFileSync(new URL('../../migrations/0008_billing.sql', import.meta.url), 'utf8') + later));
