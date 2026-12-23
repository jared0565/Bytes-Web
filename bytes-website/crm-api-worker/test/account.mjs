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
let interpose = null; // { match, fn }: fn runs once just before the next statement matching it (another request landing)
let ran = null; // an array: every statement run while it is set is recorded in it
const prep = (sql) => {
    let a = [];
    const fault = () => { ran?.push(sql); if (failNext && failNext.test(sql)) { failNext = null; throw new Error('no such column (test fault)'); } };
    const o = {
        bind: (...x) => { a = x; return o; },
        all: async () => { fault(); return { results: db.prepare(sql).all(...a) }; },
        first: async () => { fault(); return db.prepare(sql).get(...a) ?? null; },
        run: async () => { fault(); if (interpose?.match.test(sql)) { const f = interpose.fn; interpose = null; f(); } const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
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

// ── Task 3: 2FA in D1: the secret moves, a code works once, recovery codes, replace, the role check ──
// A code is good for its 30-second step and the steps either side; each check below uses its own step,
// so the checks start early in a step and cannot straddle one
if (Date.now() % 30000 > 15000) await new Promise(r => setTimeout(r, 30000 - (Date.now() % 30000) + 50));
const base = nowStep();
const twofa = (id) => db.prepare('SELECT * FROM user_2fa WHERE user_id = ?').get(id);
const verify = (s, code, extra = {}) => call('POST', '/api/auth/totp/user-verify', { pid: s.pid, code, nonce: s.nonce, ...extra });
jar.clear();
google = { id: 'g-boss', email: 'boss@bytesfx.test', verified_email: true, name: 'Bea Boss', picture: '' };
s = await signIn();
const bossCode = await totpAt(SECRET, base - 1);
[st, j] = await verify(s, bossCode);
ok('a KV-only secret still signs in, and moves to D1', st === 200 && twofa(7)?.secret === SECRET && !kv.has('totp:secret:7'), `${st} ${JSON.stringify(j)} ${JSON.stringify(twofa(7))} ${kv.has('totp:secret:7')}`);
s = await signIn();
ok('(after the move, the next sign-in still asks for the code)', s.step === 'verify-2fa', JSON.stringify(s));
[st] = await verify(s, bossCode);
ok('the same code twice is refused the second time', st === 401, String(st));
[st] = await verify(s, await totpAt(SECRET, base));
ok('(a fresh code is accepted)', st === 200, String(st));

// A pending record from before this change (no role), and an admin record whose address left ADMIN_EMAILS.
// Both carry a VALID code: only the role rule may refuse them (a wrong code would be refused anyway).
const validNext = await totpAt(SECRET, base + 1);
const pend = (rec) => { const pid = crypto.randomUUID(); kv.set(`pending_2fa:${pid}`, { value: JSON.stringify({ purpose: 'verify', nonce: 'n'.repeat(32), provider: 'google', ...rec }) }); return { pid, nonce: 'n'.repeat(32) }; };
[st] = await verify(pend({ userId: 7, email: 'boss@bytesfx.test' }), validNext);
ok('a role-less pending record is refused', st === 401, String(st));
[st] = await verify(pend({ userId: 7, email: 'gone@bytesfx.test', role: 'admin', clientId: 'agency_demo' }), validNext);
ok('an admin record for an address no longer in ADMIN_EMAILS is refused', st === 401, String(st));

// A second admin sets 2FA up for the first time
env.ADMIN_EMAILS = 'boss@bytesfx.test,second@bytesfx.test';
google = { id: 'g-second', email: 'second@bytesfx.test', verified_email: true, name: 'Sam Second', picture: '' };
s = await signIn();
const [, setup] = await call('GET', `/api/auth/totp/user-setup?pid=${s.pid}&nonce=${s.nonce}`);
const SEC2 = setup.secret || '';
[st, j] = await call('POST', '/api/auth/totp/user-enable', { pid: s.pid, code: await totpAt(SEC2, base - 1), nonce: s.nonce });
const secondId = db.prepare("SELECT id FROM users WHERE email = 'second@bytesfx.test'").get()?.id;
let codes = j.recoveryCodes || [];
ok('first setup returns 10 recovery codes in xxxx-xxxx form', st === 200 && codes.length === 10 && codes.every(c => /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(c)), `${st} ${JSON.stringify(j)}`);
ok('the secret is kept in D1, not KV', twofa(secondId)?.secret === SEC2 && twofa(secondId)?.enabled === 1 && !kv.has(`totp:secret:${secondId}`), JSON.stringify(twofa(secondId)));
ok('recovery codes are stored only as keyed hashes', codes.length === 10 && !JSON.stringify(twofa(secondId)).includes(codes[0]?.replace('-', '')) && !JSON.stringify(twofa(secondId)).includes(codes[0]), twofa(secondId)?.recovery_json);
s = await signIn();
[st] = await verify(s, (codes[0] || 'none').toLowerCase().replace('-', ''));
ok('a recovery code signs in, in lowercase and without the hyphen', st === 200, String(st));
s = await signIn();
[st] = await verify(s, codes[0]);
ok('a recovery code works once', st === 401, String(st));
const [s1, s2] = [await signIn(), await signIn()];
const both = await Promise.all([verify(s1, codes[1]), verify(s2, codes[1])]);
ok('two uses of one recovery code at the same moment: only one succeeds', both.filter(([x]) => x === 200).length === 1, both.map(([x]) => x).join(','));
let [, , okR] = both.find(([x]) => x === 200) || [];
let second = (await okR?.clone().json())?.sessionToken;
const [, meSecond] = await call('GET', '/api/auth/me', null, second);
ok('/me reports twoFactor for the admin', meSecond.twoFactor?.enabled === true && meSecond.twoFactor?.required === true && meSecond.twoFactor?.recoveryLeft === 8, JSON.stringify(meSecond.twoFactor));

// New recovery codes need a current code, and replace the old ones
[st] = await call('POST', '/api/account/2fa/recovery', { code: '000000' }, second);
ok('new recovery codes refuse a wrong code', st === 401, String(st));
[st, j] = await call('POST', '/api/account/2fa/recovery', { code: await totpAt(SEC2, base) }, second);
const oldCodes = codes; codes = j.codes || [];
ok('new recovery codes need a current code', st === 200 && codes.length === 10, `${st} ${JSON.stringify(j)}`);
// (The admins' own lock, 3 wrong codes in a row, is not what this checks: start it from zero)
db.prepare('UPDATE user_2fa SET signin_fails = 0, signin_paused_until = 0 WHERE user_id = ?').run(secondId);
s = await signIn();
[st, j] = await verify(s, oldCodes[2]);
ok('the old recovery codes stop working', st === 401, String(st));
[st, j] = await verify(s, codes[0]);
second = j.sessionToken;
ok('(a new code signs in)', st === 200, String(st));

// Replace the authenticator: a recent sign-in, the current code, and a code from the new app
jar.clear(); // the sessions below are sent as Bearer tokens; the browser's cookie would be checked first
const realNow = Date.now;
Date.now = () => realNow() - 20 * 60 * 1000;
const staleSecond = await session({ role: 'admin', clientId: 'agency_demo', userId: secondId }, 'sid-stale');
Date.now = realNow;
[st, j] = await call('POST', '/api/account/2fa/replace/start', {}, staleSecond);
ok('replace needs a recent sign-in', st === 403 && /sign in again/i.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
second = await session({ role: 'admin', clientId: 'agency_demo', userId: secondId }, 'sid-second');
const epochBefore = twofa(secondId).epoch;
[st, j] = await call('POST', '/api/account/2fa/replace/start', {}, second);
const NEW = j.secret || '';
ok('(replace starts with a new secret and its link)', st === 200 && /^[A-Z2-7]{32}$/.test(NEW) && /^otpauth:\/\/totp\//.test(j.uri || ''), `${st} ${JSON.stringify(j)}`);
[st, j] = await call('POST', '/api/account/2fa/replace/confirm', { code: await totpAt(SEC2, base + 1), newCode: await totpAt(NEW, base) }, second);
ok('replace confirms with the old code and a code from the new app, bumps the epoch and returns codes',
    st === 200 && twofa(secondId).secret === NEW && twofa(secondId).epoch > epochBefore && (j.codes || []).length === 10, `${st} ${JSON.stringify(j)} ${JSON.stringify(twofa(secondId))}`);
codes = j.codes || [];

// Five wrong codes typed while signed in pause those actions for 15 minutes, and not the sign-in
const sts = [];
for (let i = 0; i < 6; i++) sts.push((await call('POST', '/api/account/2fa/recovery', { code: '000000' }, second))[0]);
// The 5th wrong code is answered with the pause itself, and so is every try during it
ok('5 wrong in-app codes pause the actions for 15 minutes', sts.slice(0, 4).every(x => x === 401) && sts[4] === 429 && sts[5] === 429, sts.join(','));
s = await signIn();
[st] = await verify(s, codes[0]);
ok('the in-app pause does not pause sign-in', st === 200, String(st));

// ── Task 4: remembered devices: an issue time, the epoch, and device-status ──
// The clock moves on 10 minutes, so every code below comes from a step no earlier check used
const realNow4 = Date.now;
Date.now = () => realNow4() + 10 * 60 * 1000;
jar.clear();
google = { id: 'g-boss', email: 'boss@bytesfx.test', verified_email: true, name: 'Bea Boss', picture: '' };
s = await signIn();
[st, j] = await verify(s, await totp(SECRET), { rememberDevice: true });
const trustBoss = j.deviceTrustToken || '';
const bossNow = j.sessionToken;
ok('a new trust is stored as the plain user id, with its issue time', kv.get(`device:${trustBoss}`)?.value === '7' && kv.get(`device:${trustBoss}`)?.metadata?.at > 0, JSON.stringify(kv.get(`device:${trustBoss}`)));
s = await signIn(trustBoss);
ok('(the new trust skips the code)', !!s.grant && !s.step, JSON.stringify(s));
kv.set('device:00000000-0000-4000-8000-0000000000a1', { value: '7', metadata: null });
s = await signIn('00000000-0000-4000-8000-0000000000a1');
ok('an old plain record with no issue time still skips the code, while the user has no epoch', !!s.grant && !s.step, JSON.stringify(s));
jar.clear(); // the session below is sent as a Bearer token
let [, ds] = await call('POST', '/api/account/device-status', { trustToken: trustBoss }, bossNow);
ok('device-status: true for my current trust', ds.trustedForMe === true, JSON.stringify(ds));
// The authenticator changes (replace bumps the epoch): every trust issued before it ends
db.prepare('UPDATE user_2fa SET epoch = ? WHERE user_id = 7').run(Date.now() + 1000);
s = await signIn(trustBoss);
ok('after the epoch moves, an older trust stops skipping the code', s.step === 'verify-2fa' && !s.grant, JSON.stringify(s));
s = await signIn('00000000-0000-4000-8000-0000000000a1');
ok('after the epoch moves, an old plain record stops skipping it too', s.step === 'verify-2fa' && !s.grant, JSON.stringify(s));
jar.clear();
const [, dsOld] = await call('POST', '/api/account/device-status', { trustToken: trustBoss }, bossNow);
kv.set('device:00000000-0000-4000-8000-0000000000b2', { value: String(secondId), metadata: { at: Date.now() } });
const [, dsOther] = await call('POST', '/api/account/device-status', { trustToken: '00000000-0000-4000-8000-0000000000b2' }, bossNow);
const [, dsBad] = await call('POST', '/api/account/device-status', { trustToken: 'nope' }, bossNow);
const [, dsGone] = await call('POST', '/api/account/device-status', { trustToken: '00000000-0000-4000-8000-0000000000c3' }, bossNow);
ok('device-status: false for an ended trust, another user\'s, a bad token or a missing one',
    dsOld.trustedForMe === false && dsOther.trustedForMe === false && dsBad.trustedForMe === false && dsGone.trustedForMe === false, JSON.stringify([dsOld, dsOther, dsBad, dsGone]));
Date.now = realNow4;

// ── Final review fixes ──
// The clock moves on 20 minutes: fresh steps, and the earlier in-app pause is over
const realNowF = Date.now;
Date.now = () => realNowF() + 20 * 60 * 1000;
jar.clear();

// I4: a code that was just used is told so, and is not counted as a wrong guess
google = { id: 'g-second', email: 'second@bytesfx.test', verified_email: true, name: 'Sam Second', picture: '' };
db.prepare('UPDATE user_2fa SET signin_fails = 0, signin_paused_until = 0 WHERE user_id = ?').run(secondId);
s = await signIn();
const usedCode = await totp(NEW);
[st] = await verify(s, usedCode);
ok('(a fresh code signs in)', st === 200, String(st));
jar.clear();
s = await signIn();
[st, j] = await verify(s, usedCode);
ok('a code just used is refused with "just used", and is not counted toward the admin lock', st === 401 && /just used/i.test(j.error || '') && twofa(secondId).signin_fails === 0, `${st} ${JSON.stringify(j)} ${twofa(secondId).signin_fails}`);
jar.clear();
second = await session({ role: 'admin', clientId: 'agency_demo', userId: secondId }, 'sid-second-f'); // after the sign-ins, which replace the session
const failsBefore = twofa(secondId).inapp_fails;
[st, j] = await call('POST', '/api/account/2fa/recovery', { code: usedCode }, second);
ok('a just-used code typed while signed in is told so and not counted', st === 401 && /just used/i.test(j.error || '') && twofa(secondId).inapp_fails === failsBefore, `${st} ${JSON.stringify(j)} ${twofa(secondId).inapp_fails}`);

// I3: a burst of guesses sent at once is held to the limit: a right code after five wrong ones is not checked
Date.now = () => realNowF() + 40 * 60 * 1000;
second = await session({ role: 'admin', clientId: 'agency_demo', userId: secondId }, 'sid-second-g');
db.prepare('UPDATE user_2fa SET inapp_fails = 0, inapp_paused_until = 0 WHERE user_id = ?').run(secondId);
const right = await totp(NEW);
const burst = await Promise.all([...Array(9).fill('000000'), right].map(code => call('POST', '/api/account/2fa/recovery', { code }, second)));
ok('a burst of 10 guesses at once checks at most 5: the right code sent 10th is not accepted', burst.every(([x]) => x !== 200) && burst.filter(([x]) => x === 401).length <= 5, burst.map(([x]) => x).join(','));

// M1: a fault reading 2FA does not take the session check down with it
failNext = /FROM user_2fa/;
[st, j] = await call('GET', '/api/auth/me', null, second);
failNext = null;
ok('/me still answers when 2FA cannot be read, saying the state is unknown', st === 200 && j.twoFactor?.unknown === true && j.hasProfile === true, `${st} ${JSON.stringify(j.twoFactor)}`);
Date.now = realNowF;

// M8: two sign-ins for one new address at the same moment: the second finds the first's record instead of
// failing on users.email being unique
kv.set('email_client:race@shop.test', { value: 'c_shop' });
google = { id: 'g-race', email: 'race@shop.test', verified_email: true, name: 'Rae', picture: '' };
interpose = { match: /INSERT INTO users \(social_id/, fn: () => db.prepare("INSERT INTO users (social_id, provider, email, name, created_at) VALUES ('race@shop.test', 'email', 'race@shop.test', '', 0)").run() };
let raced;
try { raced = await signIn(); } catch (err) { raced = { threw: String(err?.message || err) }; }
const raceRow = db.prepare("SELECT id FROM users WHERE email = 'race@shop.test'").get();
ok('M8: a Google sign-in racing another sign-up for its address uses that record', !!raced.grant && grantOf(raced.grant)?.userId === raceRow?.id && interpose === null, `${JSON.stringify(raced)} ${JSON.stringify(raceRow)}`);

// ── M5: photo uploads: an exact hourly limit, and no photo left in the store that nothing names ──
{
db.exec("INSERT INTO users (id, social_id, provider, email, name, picture) VALUES (40, 'burst@shop.test', 'email', 'burst@shop.test', 'Bo', '')");
const bo = await session({ role: 'client', clientId: 'c_shop', userId: 40 }, 'sid-bo');
const avatarKeyOfTest = (p) => { const m = /\/api\/avatar\/([0-9a-f-]{36})$/.exec(p || ''); return m ? `avatars/${m[1]}` : null; };
// 19 uploads this hour: the next goes through and the one after is refused
db.exec(`CREATE TABLE IF NOT EXISTS avatar_uploads (user_id INTEGER PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL);
    INSERT OR REPLACE INTO avatar_uploads (user_id, window_start, n) VALUES (40, ${Date.now()}, 19)`);
ran = [];
const [twentieth] = await upload(png(0), 'image/png', String(png(0).length), bo);
const limitStatements = ran.filter(q => /avatar_uploads/.test(q) && !/^\s*CREATE\b/i.test(q));
ran = null;
const [twentyFirst] = await upload(png(1), 'image/png', String(png(1).length), bo);
ok('M5: at 19 uploads this hour the next goes through and the one after is refused', twentieth === 200 && twentyFirst === 429, `${twentieth},${twentyFirst}`);
// Two uploads at once cannot both take the last place because one statement reads and writes the count. This
// harness's requests do not interleave, so a race here would prove nothing: the statement count is the check
ok('M5: the hourly limit is one statement, so nothing reads the count and writes it later', limitStatements.length === 1, JSON.stringify(limitStatements));

// An upload lands between this upload reading the photo and replacing it: the landed one is not left behind
const landed1 = '00000000-0000-4000-8000-0000000000cc';
const keysBefore = new Set(files.keys());
interpose = { match: /UPDATE users SET picture = \?, picture_locked = 1/, fn: () => {
    const was = avatarKeyOfTest(userRow(40).picture); if (was) files.delete(was);
    files.set(`avatars/${landed1}`, { body: png(5), type: 'image/png' });
    db.prepare('UPDATE users SET picture = ? WHERE id = 40').run(`https://api.test/api/avatar/${landed1}`);
} };
db.exec('DELETE FROM avatar_uploads WHERE user_id = 40');
let [fst] = await upload(png(6), 'image/png', String(png(6).length), bo);
interpose = null;
const newKeys = [...files.keys()].filter(k => !keysBefore.has(k));
ok('M5: an upload landing at the same moment is not left in the store; the later one is the photo', fst === 200 && !files.has(`avatars/${landed1}`) && newKeys.length === 1 && newKeys[0] === avatarKeyOfTest(userRow(40).picture), `${fst} ${newKeys} ${userRow(40).picture}`);

// The database fails after the photo was stored: the photo is not left behind
const before500 = files.size;
const cleo40 = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-cleo-m5');
failNext = /UPDATE users SET picture = \?/;
let fj;
[fst, fj] = await upload(png(1), 'image/png', String(png(1).length), cleo40);
failNext = null;
ok('M5: a database fault after storing the photo removes it again', fst === 500 && files.size === before500, `${fst} ${JSON.stringify(fj)} ${files.size} vs ${before500}`);

// Remove photo while an upload lands: the uploaded one is not left behind either
[fst] = await upload(png(2), 'image/png', String(png(2).length), cleo40);
const oldKey = avatarKeyOfTest(userRow(9).picture);
const landedId = '00000000-0000-4000-8000-0000000000bb';
interpose = { match: /UPDATE users SET picture = ''/, fn: () => {
    files.delete(oldKey); files.set(`avatars/${landedId}`, { body: png(3), type: 'image/png' });
    db.prepare('UPDATE users SET picture = ? WHERE id = 9').run(`https://api.test/api/avatar/${landedId}`);
} };
[fst] = await call('DELETE', '/api/account/photo', null, cleo40);
interpose = null;
ok('M5: Remove photo while an upload lands clears it and leaves neither photo in the store', fst === 200 && userRow(9).picture === '' && !files.has(`avatars/${landedId}`) && !files.has(oldKey), `${fst} ${JSON.stringify(userRow(9).picture)} ${files.has(`avatars/${landedId}`)}`);

// "Use my Google photo", then a Google sign-in: the uploaded photo it replaces is deleted
[fst] = await upload(png(4), 'image/png', String(png(4).length), cleo40);
const uploadedKey = avatarKeyOfTest(userRow(9).picture);
await call('PUT', '/api/account/profile', { resetPhoto: true }, cleo40);
google = { id: 'g-client', email: 'client@shop.test', verified_email: true, name: 'Cleo Client', picture: 'https://g/fresh' };
await signIn();
ok('M5: the Google photo replacing an uploaded one deletes the uploaded one', userRow(9).picture === 'https://g/fresh' && !!uploadedKey && !files.has(uploadedKey), `${userRow(9).picture} ${uploadedKey} ${files.has(uploadedKey)}`);
}

// ── Open minors 5: a save for an account whose record is gone (only a manual database edit removes one):
// it says so, instead of "your photo changed" or a success that saved nothing; signing in makes the record again ──
{
db.exec("INSERT INTO users (id, social_id, provider, email, name, picture) VALUES (50, 'ghost@shop.test', 'email', 'ghost@shop.test', 'Gus', '')");
const ghost = await session({ role: 'client', clientId: 'c_shop', userId: 50 }, 'sid-ghost');
db.exec('DELETE FROM users WHERE id = 50');
const GONE = 'This account no longer exists. Sign in again.';
const stored = files.size;
let [gst, gj] = await upload(png(7), 'image/png', String(png(7).length), ghost);
ok('Open 5: a photo upload for an account that is gone says so, and the photo is not kept', gst === 404 && gj.error === GONE && files.size === stored, `${gst} ${JSON.stringify(gj)} ${files.size} vs ${stored}`);
[gst, gj] = await call('DELETE', '/api/account/photo', null, ghost);
ok('Open 5: Remove photo for an account that is gone says so', gst === 404 && gj.error === GONE, `${gst} ${JSON.stringify(gj)}`);
[gst, gj] = await call('PUT', '/api/account/profile', { name: 'New Name' }, ghost);
ok('Open 5: a name saved for an account that is gone says so', gst === 404 && gj.error === GONE, `${gst} ${JSON.stringify(gj)}`);
[gst, gj] = await call('PUT', '/api/account/profile', { resetPhoto: true }, ghost);
ok('Open 5: "use my Google photo" for an account that is gone says so', gst === 404 && gj.error === GONE, `${gst} ${JSON.stringify(gj)}`);
[gst, gj] = await call('PUT', '/api/account/profile', { resetName: true }, ghost);
ok('Open 5: "use my Google name" for an account that is gone says so', gst === 404 && gj.error === GONE, `${gst} ${JSON.stringify(gj)}`);
}
