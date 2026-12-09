// Account settings (PR 1): one user per email whatever its case, a name and photo the owner edited
// survive the next Google sign-in, the profile and photo routes, 2FA kept in D1 with recovery codes, and
// remembered devices that end when the authenticator changes. The harness plays Google, the browser's
// cookies and an authenticator app, as test/trust.mjs does.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const I = mod.__internals;
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const db = new DatabaseSync(':memory:');
// The users table as migration 0001 made it: no name_locked / picture_locked yet
db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY);
INSERT INTO crm_settings (client_id) VALUES ('c_shop');
INSERT INTO users (id, social_id, provider, email, name) VALUES (7, 'g-boss', 'google', 'boss@bytesfx.test', 'Bea Boss');
INSERT INTO users (id, social_id, provider, email, name) VALUES (9, 'client@shop.test', 'email', 'client@shop.test', '');`);
let failNext = null; // a regex: the next statement matching it throws once (a schema fault)
const prep = (sql) => {
    let a = [];
    const fault = () => { if (failNext && failNext.test(sql)) { failNext = null; throw new Error('no such column (test fault)'); } };
    const o = {
        bind: (...x) => { a = x; return o; },
        all: async () => { fault(); return { results: db.prepare(sql).all(...a) }; },
        first: async () => { fault(); return db.prepare(sql).get(...a) ?? null; },
        run: async () => { fault(); const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
    };
    return o;
};
const kv = new Map(); // key -> { value, metadata }
const KV = {
    get: async k => kv.get(k)?.value ?? null,
    getWithMetadata: async k => kv.has(k) ? { value: kv.get(k).value, metadata: kv.get(k).metadata ?? null } : { value: null, metadata: null },
    put: async (k, v, o = {}) => kv.set(k, { value: String(v), metadata: o.metadata ?? null }),
    delete: async k => kv.delete(k),
    list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }),
};
const files = new Map();
const FILES = {
    put: async (k, body, o = {}) => files.set(k, { body: new Uint8Array(body instanceof ArrayBuffer ? body : await new Response(body).arrayBuffer()), type: o.httpMetadata?.contentType }),
    get: async k => files.has(k) ? { body: files.get(k).body, httpMetadata: { contentType: files.get(k).type }, arrayBuffer: async () => files.get(k).body.buffer } : null,
    delete: async k => files.delete(k),
};
const SECRET = 'JBSWY3DPEHPK3PXP';
kv.set('totp:secret:7', { value: SECRET });
kv.set('email_client:client@shop.test', { value: 'c_shop' });
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV, FILES,
    ADMIN_EMAILS: 'boss@bytesfx.test', ALLOWED_ORIGINS: 'https://web.test', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs',
    FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/', FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/' };

// Google, played here; each sign-in sets who Google says this is
let google = { id: 'g-boss', email: 'boss@bytesfx.test', verified_email: true, name: 'Bea Boss', picture: '' };
globalThis.fetch = async (u) => /token/i.test(String(u).split('?')[0])
    ? new Response(JSON.stringify({ access_token: 'a' }))
    : new Response(JSON.stringify(google));

const jar = new Map();
const keepCookies = (r) => { for (const sc of r.headers.getSetCookie?.() || []) { const [pair, ...attrs] = sc.split(';'); const [k, v] = pair.split('='); if (attrs.some(a => /max-age=0\b/i.test(a)) || v === '') jar.delete(k.trim()); else jar.set(k.trim(), v); } };
let ip = 0;
const call = async (m, path, body, bearer, extra = {}) => {
    const raw = body instanceof Uint8Array;
    const h = { 'CF-Connecting-IP': `10.9.1.${++ip % 250}`, Origin: 'https://web.test', ...(body !== undefined && body !== null && !raw && { 'Content-Type': 'application/json' }), ...extra };
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await mod.__app.fetch(new Request('http://x' + path, { method: m, headers: h, body: raw ? body : body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} });
    keepCookies(r);
    return [r.status, await r.clone().json().catch(() => ({})), r];
};

async function totpAt(secret, step) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0; const bytes = [];
    for (const ch of secret) { value = (value << 5) | chars.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; } }
    const counter = new Uint8Array(8); let t = step;
    for (let i = 7; i >= 0; i--) { counter[i] = t & 0xff; t = Math.floor(t / 256); }
    const key = await crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter)); const o = h[19] & 0xf;
    return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
const nowStep = () => Math.floor(Date.now() / 30000);
const totp = (secret, d = 0) => totpAt(secret, nowStep() + d);

let n = 0;
async function signIn(trustToken = '') {
    const nonce = String(++n % 10).repeat(32);
    let bypass = '';
    const [, by] = await call('GET', `/api/auth/device-bypass${trustToken ? `?trust_token=${encodeURIComponent(trustToken)}` : ''}`);
    if (by.token) bypass = `&bypass=${by.token}`;
    const [, , start] = await call('GET', `/api/auth/google?redirect=dashboard${bypass}&n=${nonce}`);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const [, , back] = await call('GET', `/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);
    const to = new URL(back.headers.get('location'));
    return { nonce, grant: to.searchParams.get('session_grant'), step: to.searchParams.get('step'), pid: to.searchParams.get('pid'), err: to.searchParams.get('social_error') };
}
const userRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const usersCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const grantOf = (g) => JSON.parse(kv.get(`session_grant:${g}`)?.value || 'null');

// ── Task 1: one identity per email; the schema; the provider refresh keeps what the owner edited ──

// (1) The admin signs in through another Google account id whose email Google gives in mixed case
google = { id: 'g-boss-2', email: 'Boss@BytesFX.test', verified_email: true, name: 'Bea Boss', picture: '' };
let s = await signIn();
ok('a mixed-case provider email signs in to the same user, no second row', usersCount() === 2 && s.step === 'verify-2fa', `${usersCount()} ${JSON.stringify(s)}`);

// (1b) A client signs in with Google; Google gives their email in mixed case. The session is for their user.
google = { id: 'g-client', email: 'Client@Shop.test', verified_email: true, name: 'Cleo Client', picture: '' };
s = await signIn();
ok('a client\'s session names the user their email already has', !!s.grant && grantOf(s.grant)?.userId === 9 && usersCount() === 2, `${usersCount()} ${JSON.stringify(grantOf(s.grant))}`);

// (2) userForEmail ignores case
ok('userForEmail ignores case', typeof I.userForEmail === 'function' && await I.userForEmail(env, 'BOSS@bytesfx.test') === 7);

// (4) The schema is made on first use
const cols = () => db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name);
if (typeof I.ensureAccountSchema === 'function') await I.ensureAccountSchema(env);
ok('ensureAccountSchema adds the columns and the table', cols().includes('name_locked') && cols().includes('picture_locked') && tables().includes('user_2fa'), JSON.stringify([cols(), tables()]));

// (3) A name and photo the owner locked survive a Google sign-in; unlocked ones refresh
const locked = cols().includes('name_locked');
if (locked) db.exec("UPDATE users SET name = 'Mine', name_locked = 1, picture = 'https://x/p', picture_locked = 1 WHERE id = 7");
google = { id: 'g-boss', email: 'boss@bytesfx.test', verified_email: true, name: 'Bea Boss', picture: 'https://g/new' };
await signIn();
ok('a locked name is kept', userRow(7).name === 'Mine', JSON.stringify(userRow(7)));
ok('a locked photo is kept', userRow(7).picture === 'https://x/p', JSON.stringify(userRow(7)));
if (locked) db.exec('UPDATE users SET name_locked = 0, picture_locked = 0 WHERE id = 7');
await signIn();
ok('an unlocked name and photo refresh from the provider', userRow(7).name === 'Bea Boss' && userRow(7).picture === 'https://g/new', JSON.stringify(userRow(7)));

// (5) A schema fault in the refresh does not end the sign-in
failNext = /name_locked/;
s = await signIn();
ok('a schema fault in the refresh does not block the sign-in', s.step === 'verify-2fa' && !s.err, JSON.stringify(s));
failNext = null;

// (6) Migration 0004 can be applied at any time: before or after the worker made the schema on first use
{
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    // The suite runs from test/.build
    const sql = readFileSync(fileURLToPath(new URL('../../migrations/0004_account_settings.sql', import.meta.url)), 'utf8');
    let applied = true;
    try { db.exec(sql); db.exec(sql); } catch (e) { applied = false; console.log('   ', e.message); }
    ok('migration 0004 applies cleanly after the worker made the schema, and twice', applied);
}
