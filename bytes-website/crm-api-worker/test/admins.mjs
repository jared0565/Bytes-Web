// Admin access: a session lasts only while its address is on the admin list, and the limit on wrong codes
// holds for codes sent at the same moment, at both admin sign-ins (an admin account's, and the access key's).
// The harness plays Google, the browser's cookies and an authenticator app, as test/account.mjs does.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const db = new DatabaseSync(':memory:');
// admin_key_2fa as migration 0007 made it, with a row in it, as it is in production
db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
CREATE TABLE settings_history (id INTEGER PRIMARY KEY, client_id TEXT, ts INTEGER);
INSERT INTO crm_settings VALUES ('c_shop', 'pro', 0, 0);
CREATE TABLE admin_key_2fa (id INTEGER PRIMARY KEY CHECK (id = 1), last_step INTEGER NOT NULL DEFAULT 0);
INSERT INTO admin_key_2fa VALUES (1, 5);
INSERT INTO users (id, social_id, provider, email, name) VALUES (7, 'g-boss', 'google', 'boss@bytesfx.test', 'Bea Boss'),
    (8, 'g-moved', 'google', 'old-address@bytesfx.test', 'Mo Moved'), (9, 'g-client', 'google', 'client@shop.test', 'Cleo'), (10, 'g-new', 'google', 'before@bytesfx.test', 'Nel New');`);
// While slow is on, the database and the store answer after a few milliseconds, as the real ones do: requests
// sent at the same moment then really overlap
let slow = false, dbFails = null;
const turn = () => slow ? new Promise(r => setTimeout(r, 4)) : undefined;
const prep = (sql) => {
    let a = [];
    const go = async (f) => { await turn(); if (dbFails?.test(sql)) throw new Error('D1 fault'); return f(); };
    const o = {
        bind: (...x) => { a = x; return o; },
        all: () => go(() => ({ results: db.prepare(sql).all(...a) })),
        first: () => go(() => db.prepare(sql).get(...a) ?? null),
        run: () => go(() => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }),
    };
    return o;
};
const kv = new Map();
const KV = {
    get: async k => { await turn(); return kv.get(k)?.value ?? null; },
    getWithMetadata: async k => { await turn(); return { value: kv.get(k)?.value ?? null, metadata: kv.get(k)?.metadata ?? null }; },
    put: async (k, v, o = {}) => { await turn(); kv.set(k, { value: String(v), metadata: o.metadata ?? null }); },
    delete: async k => { await turn(); kv.delete(k); },
    list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }),
};
const SECRET = 'JBSWY3DPEHPK3PXP';
for (const k of ['totp:secret', 'totp:secret:7', 'totp:secret:8']) kv.set(k, { value: SECRET });
kv.set('email_client:client@shop.test', { value: 'c_shop' });
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    ADMIN_SECRET: 'the-key', ADMIN_EMAILS: 'boss@bytesfx.test, Moved@BytesFX.test, new@bytesfx.test', ALLOWED_ORIGINS: 'https://web.test', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs',
    FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/', FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/' };
const LIST = env.ADMIN_EMAILS;
let google = {}, mails = [];
globalThis.fetch = async (u, init) => {
    if (/token/i.test(String(u).split('?')[0])) return new Response(JSON.stringify({ access_token: 'a' }));
    if (/userinfo|googleapis\.com\/oauth2/i.test(String(u))) return new Response(JSON.stringify(google));
    mails.push(String(init?.body || '')); return new Response('{"id":"m"}');
};
let ip = 0;
const call = async (method, path, body, bearer) => {
    const h = { 'CF-Connecting-IP': `10.9.${Math.floor(++ip / 250)}.${ip % 250}`, Origin: 'https://web.test', ...(body && { 'Content-Type': 'application/json' }), ...(bearer && { Authorization: 'Bearer ' + bearer }) };
    const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} });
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
// The clock stands still in the middle of a step, and moves only when a check moves it
const realNow = Date.now;
let clock = Math.floor(realNow() / 30000) * 30000 + 15000;
Date.now = () => clock;
const MIN = 60000, HOUR = 60 * MIN;
const later = (ms) => { clock += ms; };
const right = () => totpAt(SECRET, Math.floor(clock / 30000));
const nextRight = () => { later(30000); return right(); };
// A code that is right for none of the steps the server takes
const wrong = async () => { const s = Math.floor(clock / 30000), taken = await Promise.all([-1, 0, 1].map(d => totpAt(SECRET, s + d))); return ['000000', '111111', '222222', '333333'].find(c => !taken.includes(c)); };
let n = 0;
async function signIn(who) {
    google = { verified_email: true, name: 'X', picture: '', ...who };
    const nonce = String(++n % 10).repeat(32);
    const [, , start] = await call('GET', `/api/auth/google?redirect=dashboard&n=${nonce}`);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const [, , back] = await call('GET', `/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);
    const to = new URL(back.headers.get('location')).searchParams;
    return { nonce, grant: to.get('session_grant'), step: to.get('step'), pid: to.get('pid') };
}
const BOSS = { id: 'g-boss', email: 'boss@bytesfx.test' }, MOVED = { id: 'g-moved', email: 'moved@bytesfx.test' };
const verify = (s, code, extra = {}) => call('POST', '/api/auth/totp/user-verify', { pid: s.pid, code, nonce: s.nonce, ...extra });
const works = async (t) => (await call('GET', '/api/admin/models', null, t))[0];
const session = async (payload, sid) => { kv.set(payload.userId ? `active_session:${payload.userId}` : 'active_session:admin', { value: sid }); return mod.signJWT({ ...payload, sessionId: sid }, 'x'); };
const without = async (list, f) => { env.ADMIN_EMAILS = list; try { return await f(); } finally { env.ADMIN_EMAILS = LIST; } };

// ── The first key login after the count was added to a table that is already there ──
{
    const start = async () => (await call('POST', '/api/auth/login', { key: 'the-key' }))[1].pendingId;
    const p = await start();
    dbFails = /ALTER TABLE admin_key_2fa|SELECT (signin_fails|signin_paused_until|pause_level) FROM admin_key_2fa/;
    const [bad1] = await call('POST', '/api/auth/totp', { pendingId: p, code: await right() });
    dbFails = null;
    const [good1, in1] = await call('POST', '/api/auth/totp', { pendingId: p, code: await right() });
    ok('a fault while the count is being added refuses that login only: the next try signs in', bad1 === 500 && good1 === 200 && !!in1.sessionToken, `${bad1} ${good1}`);
}

// ── An admin taken off the list ──────────────────────────────────────────────
let s = await signIn(BOSS), st, j;
[st, j] = await verify(s, await nextRight(), { rememberDevice: true });
const boss = j.sessionToken, trust = j.deviceTrustToken;
ok('an admin signs in', st === 200 && await works(boss) === 200, String(st));
await without('someone@bytesfx.test', async () => {
    ok('an admin taken off the list has no access from the next request', await works(boss) === 401);
    ok('  nor through /me', (await call('GET', '/api/auth/me', null, boss))[0] === 401);
    [st] = await call('DELETE', '/api/admin/clients/c_shop', { confirm: 'c_shop' }, boss);
    ok('  nor can they delete a client', st === 401 && !!db.prepare("SELECT 1 FROM crm_settings WHERE client_id = 'c_shop'").get(), String(st));
});
await without('', async () => ok('an empty list lets no admin account in', await works(boss) === 401));
ok('put back on the list, the same session works', await works(boss) === 200);

// Their Google account now has another address than the one the user record was made with
s = await signIn(MOVED);
[st, j] = await verify(s, await nextRight(), { rememberDevice: true });
const moved = j.sessionToken, movedTrust = j.deviceTrustToken;
ok('an admin whose record has an older address is let in by the address they signed in with', st === 200 && await works(moved) === 200, `${st} ${await works(moved)}`);
await without('boss@bytesfx.test', async () => ok('  and is out when that address leaves the list', await works(moved) === 401));

// The same for an admin who sets 2FA up at this sign-in
{
    s = await signIn({ id: 'g-new', email: 'new@bytesfx.test' });
    const [, setup] = await call('GET', `/api/auth/totp/user-setup?pid=${s.pid}&nonce=${s.nonce}`);
    [st, j] = await call('POST', '/api/auth/totp/user-enable', { pid: s.pid, nonce: s.nonce, code: await totpAt(setup.secret, Math.floor(clock / 30000)) });
    ok('  also when they have just set up 2FA', s.step === 'setup-2fa' && st === 200 && await works(j.sessionToken) === 200, `${s.step} ${st}`);
}

// Sessions from before the address was kept in them
const older = await session({ role: 'admin', clientId: 'agency_demo', userId: 7 }, 'old-boss');
ok('a session from before this goes by the address of its user record', await works(older) === 200);
await without('moved@bytesfx.test', async () => ok('  and ends with it', await works(older) === 401));
ok('an admin session for a user who does not exist is refused', await works(await session({ role: 'admin', clientId: 'agency_demo', userId: 4040 }, 'none')) === 401);
const older2 = await session({ role: 'admin', clientId: 'agency_demo', userId: 7 }, 'old-boss2');
dbFails = /FROM users/;
st = await works(older2);
dbFails = null;
ok('a database fault is a fault, not a sign-out', st === 500, String(st));
await without('', async () => ok('the access key\'s session has no address and is not affected', await works(await session({ role: 'admin', clientId: 'agency_demo' }, 'key-1')) === 200));
[st] = await without('', () => call('GET', '/api/leads', null, 'x'));
ok('(a session that cannot be read is refused)', st === 401);

// A remembered device gets a grant, which is exchanged for a session up to two minutes later
const grantFor = async (who = BOSS, token = trust) => {
    google = { verified_email: true, name: 'X', picture: '', ...who };
    const [, by] = await call('GET', `/api/auth/device-bypass?trust_token=${token}`);
    const nonce = 'g'.repeat(32);
    const [, , start] = await call('GET', `/api/auth/google?redirect=dashboard&bypass=${by.token}&n=${nonce}`);
    const [, , back] = await call('GET', `/api/auth/google/callback?code=c&state=${encodeURIComponent(new URL(start.headers.get('location')).searchParams.get('state'))}`);
    return new URL(back.headers.get('location')).searchParams.get('session_grant');
};
const redeem = (g) => call('GET', `/api/auth/redeem-grant?token=${g}&nonce=${'g'.repeat(32)}`);
let g = await grantFor();
[st, j] = await redeem(g);
ok('a remembered device signs an admin in', !!g && st === 200 && await works(j.sessionToken) === 200, `${g} ${st}`);
await without('moved@bytesfx.test', async () => ok('  that session ends with the list too', await works(j.sessionToken) === 401));
[st, j] = await redeem(await grantFor(MOVED, movedTrust));
ok('  also an admin whose record has an older address', st === 200 && await works(j.sessionToken) === 200, String(st));
g = await grantFor();
[st, j] = await without('moved@bytesfx.test', () => redeem(g));
ok('a grant given before the admin left the list gives no session', !!g && st === 401 && !j.sessionToken, `${st}`);

// ── Wrong codes at an admin account's sign-in: 3, then 24 hours ──────────────
const fails = (id) => db.prepare('SELECT signin_fails, signin_paused_until FROM user_2fa WHERE user_id = ?').get(id);
later(MIN);
const logins = []; for (let i = 0; i < 6; i++) logins.push(await signIn(BOSS));
let bad = await wrong(), good = await right();
slow = true;
const burst = await Promise.all([...Array(40)].map((_, i) => verify(logins[i % 5], bad)).concat(verify(logins[5], good)));
slow = false;
const count = (rs, code) => rs.filter(([x]) => x === code).length;
ok('41 codes sent at once: at most 3 are checked, and the right one sent last gets no session', count(burst, 401) <= 3 && count(burst, 200) === 0, `401:${count(burst, 401)} 200:${count(burst, 200)}`);
ok('  code entry is then paused for 24 hours', Math.abs(fails(7).signin_paused_until - clock - 24 * HOUR) < MIN, JSON.stringify(fails(7)));
later(23 * HOUR);
[st, j] = await verify(await signIn(BOSS), await right());
ok('  a right code after 23 hours is still refused, and the page is told', st === 429 && j.locked === true && /Try again in/.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
later(HOUR + MIN);
[st, j] = await verify(await signIn(BOSS), await right());
ok('  after 24 hours it signs in, and the count starts again', st === 200 && !!j.sessionToken && fails(7).signin_fails === 0, `${st} ${JSON.stringify(fails(7))}`);

{
    const four = []; for (let i = 0; i < 4; i++) four.push(await signIn(BOSS));
    later(MIN); bad = await wrong(); good = await right();
    slow = true;
    const rs = await Promise.all([verify(four[0], bad), verify(four[1], bad), verify(four[2], bad), verify(four[3], good)]);
    slow = false;
    ok('a right code sent fourth, beside three wrong ones, is not checked', rs[3][0] === 429 && !rs[3][1].sessionToken, rs.map(([x]) => x).join());
    later(25 * HOUR);
    await verify(await signIn(BOSS), await right());
}

s = await signIn(BOSS); later(MIN); bad = await wrong();
const said = []; for (let i = 0; i < 2; i++) said.push(await verify(s, bad));
ok('one at a time, the tries left are said', said.map(([x, y]) => `${x} ${y.error}`).join('|') === '401 Invalid code. 2 attempts remaining.|401 Invalid code. 1 attempt remaining.', said.map(([x, y]) => `${x} ${y.error}`).join('|'));
const used = await right();
[st] = await verify(await signIn(MOVED), used);
s = await signIn(BOSS);
[st, j] = await verify(s, used);
ok('a right code still signs in after two wrong ones, and clears them', st === 200 && fails(7).signin_fails === 0, `${st} ${JSON.stringify(fails(7))}`);
s = await signIn(BOSS);
for (let i = 0; i < 4; i++) [st, j] = await verify(s, used);
ok('a code just used is not counted as a wrong one', st === 401 && j.used === true && fails(7).signin_fails === 0, `${st} ${JSON.stringify(j)} ${JSON.stringify(fails(7))}`);
later(MIN); bad = await wrong();
for (let i = 0; i < 3; i++) [st, j] = await verify(s, bad);
ok('the third wrong code pauses for 24 hours', st === 429 && j.locked === true && /24 hours/.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
later(25 * HOUR);
s = await signIn(BOSS); bad = await wrong();
for (let i = 0; i < 3; i++) [st, j] = await verify(s, bad);
ok('  and so does every later one', st === 429 && Math.abs(fails(7).signin_paused_until - clock - 24 * HOUR) < MIN, `${st} ${JSON.stringify(fails(7))}`);
[st] = await verify(await signIn(MOVED), await right());
ok('one admin\'s pause is not another\'s', st === 200, String(st));

// ── Wrong codes after the access key ─────────────────────────────────────────
const keyLogin = async () => (await call('POST', '/api/auth/login', { key: 'the-key' }))[1].pendingId;
const finish = (pendingId, code) => call('POST', '/api/auth/totp', { pendingId, code });
const keyRow = () => db.prepare('SELECT * FROM admin_key_2fa WHERE id = 1').get();
later(MIN);
[st, j] = await finish(await keyLogin(), await right());
ok('the key and a right code sign in, on the table as it was before', st === 200 && await works(j.sessionToken) === 200, `${st} ${JSON.stringify(j).slice(0, 60)}`);
later(MIN);
const pend = []; for (let i = 0; i < 9; i++) pend.push(await keyLogin());
bad = await wrong(); good = await right();
slow = true;
const kb = await Promise.all([...Array(40)].map((_, i) => finish(pend[i % 8], bad)).concat(finish(pend[8], good)));
slow = false;
ok('41 codes at once over 9 key logins: at most 5 are checked, and the right one sent last gets no session', count(kb, 401) <= 5 && count(kb, 200) === 0, `401:${count(kb, 401)} 200:${count(kb, 200)}`);
[st, j] = await finish(await keyLogin(), good);
ok('  code entry is then paused, for a new key login too', st === 429 && /Try again in 15 minutes/.test(j.error || '') && !j.sessionToken, `${st} ${JSON.stringify(j)}`);
[st] = await finish('00000000-0000-4000-8000-000000000000', bad);
ok('  a code without the key says nothing and counts for nothing', st === 401, String(st));
later(16 * MIN);
[st, j] = await finish(await keyLogin(), await right());
ok('  after the pause a right code signs in, and the count starts again', st === 200 && keyRow().signin_fails === 0, `${st} ${JSON.stringify(keyRow())}`);
for (let i = 0; i < 9; i++) await finish('00000000-0000-4000-8000-000000000000', bad);
ok('someone without the key cannot pause it', keyRow().signin_fails === 0 && keyRow().signin_paused_until <= clock, JSON.stringify(keyRow()));
const paused = [];
for (let round = 0; round < 3; round++) {
    const p = await keyLogin(); bad = await wrong();
    for (let i = 0; i < 5; i++) [st, j] = await finish(p, bad);
    paused.push(Math.round((keyRow().signin_paused_until - clock) / MIN));
    later(keyRow().signin_paused_until - clock + MIN);
}
ok('five wrong codes in a row pause it, longer each time', st === 429 && paused.join() === '15,60,240', paused.join());
{
    const p = await keyLogin(), c = await right();
    await finish(p, c);
    const p2 = await keyLogin();
    for (let i = 0; i < 7; i++) [st, j] = await finish(p2, c);
    ok('a code just used is said so and not counted here either', st === 401 && j.used === true && keyRow().signin_fails === 0, `${st} ${JSON.stringify(j)} ${JSON.stringify(keyRow())}`);
}
Date.now = realNow;
