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

// ── Task 2: the profile routes and the avatar ──
// Sessions made directly: the admin (user 7), a client (user 9), and a legacy admin-key session (no user)
const session = async (payload, sid) => { kv.set(payload.userId ? `active_session:${payload.userId}` : 'active_session:admin', { value: sid }); return mod.signJWT({ ...payload, sessionId: sid }, env.JWT_SECRET, 3600); };
const boss = await session({ role: 'admin', clientId: 'agency_demo', userId: 7 }, 'sid-boss');
const keyAdmin = await session({ role: 'admin', clientId: 'agency_demo' }, 'sid-key');
jar.clear();
const png = (extra = 0) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(32 + extra).fill(7)]);
const upload = (bytes, type = 'image/png', len = String(bytes.length), who = boss) => call('PUT', '/api/account/photo', bytes, who, { 'Content-Type': type, ...(len !== null && { 'Content-Length': len }) });

let [st, j] = await call('PUT', '/api/account/profile', { name: '  Bea B.  ' }, boss);
ok('a name is saved, trimmed and locked', st === 200 && userRow(7).name === 'Bea B.' && userRow(7).name_locked === 1, `${st} ${JSON.stringify(j)} ${JSON.stringify(userRow(7))}`);
[st, j] = await call('PUT', '/api/account/profile', { name: '   ' }, boss);
ok('an empty name is refused, naming the field', st === 400 && j.field === 'name', `${st} ${JSON.stringify(j)}`);
[st] = await call('PUT', '/api/account/profile', { name: 'x'.repeat(81) }, boss);
ok('an 81-character name is refused', st === 400, String(st));
[st] = await call('PUT', '/api/account/profile', { name: 'Bea\u202eB' }, boss);
ok('a bidi-override in a name is refused', st === 400, String(st));
[st] = await call('PUT', '/api/account/profile', { name: 'Bea\u200bB' }, boss);
ok('a zero-width character in a name is refused', st === 400, String(st));
const [, , pre] = await call('OPTIONS', '/api/account/profile', null, null, { 'Access-Control-Request-Method': 'PUT' });
ok('the dashboard may send PUT (CORS)', (pre.headers.get('Access-Control-Allow-Methods') || '').includes('PUT'));

[st, j] = await upload(png());
const firstKey = [...files.keys()][0];
ok('a PNG is stored under avatars/ and the picture points to it', st === 200 && /\/api\/avatar\/[0-9a-f-]{36}$/.test(j.picture || '') && files.size === 1 && /^avatars\/[0-9a-f-]{36}$/.test(firstKey || '') && userRow(7).picture_locked === 1, `${st} ${JSON.stringify(j)} ${[...files.keys()]}`);
[st] = await upload(new TextEncoder().encode('<html><script>alert(1)</script></html>'));
ok('an HTML file sent as image/png is refused, and nothing is stored', st === 400 && files.size === 1, `${st} ${files.size}`);
[st] = await upload(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml');
ok('an SVG is refused', st === 400 && files.size === 1, `${st}`);
[st] = await upload(png(), 'image/png', null);
ok('an upload without Content-Length is refused', st === 411, String(st));
[st] = await upload(png(), 'image/png', String(3 * 1024 * 1024));
ok('an upload over 2 MB is refused before it is read', st === 413, String(st));
[st, j] = await upload(png(5));
ok('a second upload deletes the first object', st === 200 && files.size === 1 && !files.has(firstKey), `${st} ${[...files.keys()]}`);
const avatarId = (j.picture || '').split('/').pop();
let [ast, , ar] = await call('GET', `/api/avatar/${avatarId}`);
ok('the avatar is served as the sniffed type, with CORP cross-origin, nosniff and a sandbox CSP', ast === 200
    && ar.headers.get('Cross-Origin-Resource-Policy') === 'cross-origin' && /sandbox/.test(ar.headers.get('Content-Security-Policy') || '')
    && ar.headers.get('X-Content-Type-Options') === 'nosniff' && ar.headers.get('Content-Type') === 'image/png' && /max-age=3600/.test(ar.headers.get('Cache-Control') || ''),
    `${ast} ${[...ar.headers].map(h => h.join('=')).join(' | ')}`);
[ast] = await call('GET', '/api/avatar/not-a-uuid');
const [ast2] = await call('GET', '/api/avatar/00000000-0000-4000-8000-000000000000');
ok('an unknown or malformed avatar id is a 404', ast === 404 && ast2 === 404, `${ast} ${ast2}`);
[st] = await call('DELETE', '/api/account/photo', null, boss);
ok('removing the photo clears it, keeps it locked and deletes the object', st === 200 && userRow(7).picture === '' && userRow(7).picture_locked === 1 && files.size === 0, `${st} ${JSON.stringify(userRow(7))}`);
[st] = await call('PUT', '/api/account/profile', { resetName: true, resetPhoto: true }, boss);
ok('"use my Google name and photo" clears both locks', st === 200 && userRow(7).name_locked === 0 && userRow(7).picture_locked === 0, `${st} ${JSON.stringify(userRow(7))}`);
let last = 0;
for (let i = 0; i < 20; i++) [last] = await upload(png(i));
ok('the 21st upload in an hour is refused', last === 429, String(last));
const [, me] = await call('GET', '/api/auth/me', null, boss);
ok('/me reports hasProfile, the sign-in email and twoFactor', me.hasProfile === true && me.signInEmail === 'boss@bytesfx.test' && typeof me.twoFactor === 'object', JSON.stringify(me));
const [, meKey] = await call('GET', '/api/auth/me', null, keyAdmin);
[st] = await call('PUT', '/api/account/profile', { name: 'Key' }, keyAdmin);
ok('a key session has no profile, and the profile route refuses it', meKey.hasProfile === false && st === 403, `${JSON.stringify(meKey)} ${st}`);
