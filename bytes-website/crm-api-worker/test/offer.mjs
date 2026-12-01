// Someone new who presses "Log in" is offered a free trial, not left at a dead end.
//
// The dashboard's sign-in screen only signs in people who already have a chatbot. A new account was
// sent back with a small line of text and no way on. Now the server hands the page a token it can
// carry to the sign-up page, where the name and email are read from it and the link that verifies
// the email is sent. The token is no session and no proof: the email is still confirmed by link.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT DEFAULT 'free', trial_started_at INTEGER DEFAULT 0, trial_ends_at INTEGER DEFAULT 0);
CREATE TABLE users (id INTEGER PRIMARY KEY, social_id TEXT, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; },
  all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null,
  run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const ttls = {};
const kvs = () => { const mp = new Map(); return { mp, get: async k => mp.get(k) ?? null, put: async (k, v, opt = {}) => { ttls[k] = opt.expirationTtl; mp.set(k, v); }, delete: async k => mp.delete(k), list: async () => ({ keys: [] }) }; };
const OT = kvs(), CS = kvs();
const env = { DB: { prepare: prep }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: OT, CLIENT_SETTINGS: CS, ADMIN_EMAILS: 'boss@bytesfx.com',
  GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/', FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/' };
let who = {};
globalThis.fetch = async (u) => { u = String(u); if (u.includes('dns-query') || u.includes('resend')) throw new Error(`unexpected call to ${u}`); return u.includes('token') ? new Response(JSON.stringify({ access_token: 'a' })) : new Response(JSON.stringify(who)); };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0, seq = 0;
const get = (path) => mod.__app.fetch(new Request('http://x' + path, { headers: { 'CF-Connecting-IP': `10.8.0.${++ip}` }, redirect: 'manual' }), env, { waitUntil() {} });
const nonce = () => `n${String(++seq).padStart(3, '0')}${'a'.repeat(28)}`;
// One Google sign-in started from the dashboard's sign-in screen. Returns where the browser is sent back to.
async function logIn(user, n) {
  who = user;
  const start = await get(`/api/auth/google?redirect=dashboard&n=${n}`);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const back = await get(`/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);
  return new URL(back.headers.get('location'));
}
const count = (prefix) => [...OT.mp.keys()].filter(k => k.startsWith(prefix)).length;

// ── Someone new ──────────────────────────────────────────────────────────────
let n = nonce();
let to = await logIn({ id: 'g1', email: 'Nina@Example.com', verified_email: true, name: 'Nina New' }, n);
const token = to.searchParams.get('signup_token') || '';
ok('a new account is sent back to the sign-in screen, still refused', to.origin + to.pathname === 'https://web.test/dashboard/' && to.searchParams.get('social_error') === 'not_authorized', to.href);
ok('with a token the page can carry to the sign-up page', /^[0-9a-f-]{36}$/.test(token) && OT.mp.has(`exchange:${token}`), to.href);
ok('the address it is sent back to holds no name and no email', !/nina|example/i.test(to.href), to.href);
ok('the token is kept for 15 minutes', ttls[`exchange:${token}`] === 900, String(ttls[`exchange:${token}`]));
ok('it starts no session and gives no proof', !to.searchParams.get('session_grant') && count('session_grant:') === 0 && count('signup_proof:') === 0);
let r = await get(`/api/auth/exchange?token=${token}&nonce=${'z'.repeat(32)}`);
ok('another browser cannot read the token', r.status === 401, String(r.status));
// (a refused read uses the token up, as for any sign-in: the visitor signs in again)
n = nonce();
to = await logIn({ id: 'g1', email: 'nina@example.com', verified_email: true, name: 'Nina New' }, n);
r = await get(`/api/auth/exchange?token=${to.searchParams.get('signup_token')}&nonce=${n}`);
let j = await r.json();
ok('the browser that signed in reads the name and email from it, and no proof', r.status === 200 && j.email === 'nina@example.com' && j.name === 'Nina New' && j.provider === 'google' && !j.signupProof && count('signup_proof:') === 0, `${r.status} ${JSON.stringify(j)}`);
r = await get(`/api/auth/exchange?token=${to.searchParams.get('signup_token')}&nonce=${n}`);
ok('the token works once', r.status === 404, String(r.status));
to = await logIn({ id: 'g2', email: 'maybe@example.com', verified_email: false, name: 'Maybe' }, nonce());
// (it is sent the sign-up link by email, with the reply an owner's address would get: see maillink.mjs)
ok('an account whose email the provider has not confirmed gets no token on the page', to.searchParams.get('signin') === 'link_sent' && !to.searchParams.has('signup_token') && !to.searchParams.has('session_grant'), to.href);

// ── Who is not offered a trial ───────────────────────────────────────────────
to = await logIn({ id: 'g3', name: 'No Email' }, nonce());
ok('an account that shares no email gets no token', to.searchParams.get('social_error') === 'not_authorized' && !to.searchParams.has('signup_token'), to.href);
to = await logIn({ id: 'g4', email: 'boss@bytesfx.com', verified_email: false, name: 'Boss?' }, nonce());
ok('an admin address the provider has not confirmed gets no token and no session', to.searchParams.get('signin') === 'link_sent' && !to.searchParams.has('signup_token') && !to.searchParams.has('session_grant'), to.href);
OT.mp.set('email_client:house@example.com', 'default'); OT.mp.set('email_client:demo@example.com', 'agency_demo');
for (const email of ['house@example.com', 'demo@example.com']) {
  to = await logIn({ id: `g-${email}`, email, verified_email: true, name: 'X' }, nonce());
  ok(`an address tied to the ${email.split('@')[0]} account gets no token`, to.searchParams.get('social_error') === 'not_authorized' && !to.searchParams.has('signup_token'), to.href);
}

OT.mp.set('email_client:otto@example.com', 'otto-1234');
to = await logIn({ id: 'g6', email: 'otto@example.com', verified_email: false, name: 'Not Otto' }, nonce());
ok('an address that has a chatbot, from an account whose email is not confirmed, gets no session and no offer', to.searchParams.get('signin') === 'link_sent' && !to.searchParams.has('signup_token') && !to.searchParams.has('session_grant'), to.href);

// ── An owner still signs in ──────────────────────────────────────────────────
OT.mp.set('email_client:olga@example.com', 'olga-1234');
const before = count('exchange:');
to = await logIn({ id: 'g5', email: 'olga@example.com', verified_email: true, name: 'Olga' }, nonce());
ok('an owner is signed in as before, with no offer', /^[0-9a-f-]{36}$/.test(to.searchParams.get('session_grant') || '') && !to.searchParams.has('signup_token') && !to.searchParams.has('social_error') && count('exchange:') === before, to.href);
