// "Don't ask for 2FA on this device for 30 days" (the admin's sign-in). After a code is entered with the
// box ticked, the next sign-ins on that browser skip the code until the 30 days are up.
//
// Logging out used to delete the device's trust, so an admin who logged out and signed in again was asked
// for the code every time, whatever the box said. Logging out ends the session, not the device's trust.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, social_id TEXT, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
INSERT INTO users (id, social_id, provider, email, name) VALUES (7, 'g-boss', 'google', 'boss@bytesfx.test', 'Bea Boss');`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kv = new Map();
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k), list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
const SECRET = 'JBSWY3DPEHPK3PXP';
kv.set('totp:secret:7', SECRET);
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    ADMIN_EMAILS: 'boss@bytesfx.test', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/', FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/' };

// Google, played here: the admin, with a confirmed email
globalThis.fetch = async (u) => /token/i.test(String(u).split('?')[0])
    ? new Response(JSON.stringify({ access_token: 'a' }))
    : new Response(JSON.stringify({ id: 'g-boss', email: 'boss@bytesfx.test', verified_email: true, name: 'Bea Boss' }));

// The browser's cookies for crm-api, kept as the browser would (a third-party cookie it does send)
const jar = new Map();
const keepCookies = (r) => { for (const sc of r.headers.getSetCookie?.() || []) { const [pair, ...attrs] = sc.split(';'); const [k, v] = pair.split('='); if (attrs.some(a => /max-age=0\b/i.test(a)) || v === '') jar.delete(k.trim()); else jar.set(k.trim(), v); } };
let ip = 0;
const call = async (m, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.9.0.${++ip}` };
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await mod.__app.fetch(new Request('http://x' + path, { method: m, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} });
    keepCookies(r);
    return [r.status, await r.clone().json().catch(() => ({})), r];
};

async function totp(secret) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0; const bytes = [];
    for (const ch of secret) { value = (value << 5) | chars.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; } }
    const counter = new Uint8Array(8); let t = Math.floor(Date.now() / 30000);
    for (let i = 7; i >= 0; i--) { counter[i] = t & 0xff; t = Math.floor(t / 256); }
    const key = await crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter)); const o = h[19] & 0xf;
    return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}

// One sign-in from the dashboard's "Sign in with Google", as main.js does it: ask for a bypass with the
// stored trust token, then go through Google. Returns where the dashboard is sent: a session, or the 2FA screen.
let n = 0;
async function signIn(trustToken) {
    const nonce = String(++n).repeat(32).slice(0, 32);
    let bypass = '';
    const [, by] = await call('GET', `/api/auth/device-bypass${trustToken ? `?trust_token=${encodeURIComponent(trustToken)}` : ''}`);
    if (by.token) bypass = `&bypass=${by.token}`;
    const [, , start] = await call('GET', `/api/auth/google?redirect=dashboard${bypass}&n=${nonce}`);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const [, , back] = await call('GET', `/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);
    const to = new URL(back.headers.get('location'));
    return { nonce, grant: to.searchParams.get('session_grant'), step: to.searchParams.get('step'), pid: to.searchParams.get('pid') };
}

// First sign-in on this browser: the code is asked, and the box is ticked
let s = await signIn('');
ok('(a first sign-in asks for the code)', s.step === 'verify-2fa' && !!s.pid, JSON.stringify(s));
let [st, j] = await call('POST', '/api/auth/totp/user-verify', { pid: s.pid, code: await totp(SECRET), rememberDevice: true, nonce: s.nonce });
const trust = j.deviceTrustToken, session = j.sessionToken;
ok('(the code is accepted and the device is remembered)', st === 200 && !!trust && !!session, `${st} ${JSON.stringify(j)}`);

// Control: the next sign-in skips the code
s = await signIn(trust);
ok('a sign-in on the remembered device skips the code', !!s.grant && !s.step, JSON.stringify(s));

// The admin logs out (the dashboard sends the session and, where the browser allows it, the device cookie)
[st] = await call('POST', '/api/auth/logout', null, session);
ok('(logging out works)', st === 200, String(st));
s = await signIn(trust);
ok('after logging out, a sign-in on the remembered device still skips the code', !!s.grant && !s.step, JSON.stringify(s));

// The box left unticked: nothing is remembered, and the code is asked every time
jar.clear();
s = await signIn('');
[st, j] = await call('POST', '/api/auth/totp/user-verify', { pid: s.pid, code: await totp(SECRET), rememberDevice: false, nonce: s.nonce });
ok('(without the box, no trust token is given)', st === 200 && !j.deviceTrustToken, JSON.stringify(j));
s = await signIn('');
ok('so the next sign-in on a device never remembered asks for the code', s.step === 'verify-2fa' && !s.grant, JSON.stringify(s));

// A trust token is only as good as its record: one that has run out (or never was) skips nothing
s = await signIn('00000000-0000-4000-8000-000000000000');
ok('an unknown trust token skips nothing', s.step === 'verify-2fa' && !s.grant, JSON.stringify(s));
