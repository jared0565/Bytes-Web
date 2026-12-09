// Account settings PR 2: optional 2FA for clients. A client turns it on and off from Account settings; once it
// is on, every way a client session is issued asks for the code unless the device is remembered; wrong codes
// pause code entry, longer each time. The harness plays Google, the browser's cookies, an authenticator app
// and the mail service, as test/account.mjs and test/maillink.mjs do.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const I = mod.__internals;
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY);
INSERT INTO crm_settings (client_id) VALUES ('c_shop');
INSERT INTO users (id, social_id, provider, email, name) VALUES (7, 'g-boss', 'google', 'boss@bytesfx.test', 'Bea Boss');
INSERT INTO users (id, social_id, provider, email, name) VALUES (9, 'client@shop.test', 'email', 'client@shop.test', 'Cleo');`);
const prep = (sql) => {
    let a = [];
    const o = {
        bind: (...x) => { a = x; return o; },
        all: async () => ({ results: db.prepare(sql).all(...a) }),
        first: async () => db.prepare(sql).get(...a) ?? null,
        run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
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
kv.set('email_client:client@shop.test', { value: 'c_shop' });
kv.set('mail:default', { value: JSON.stringify({ provider: 'resend', apiKey: 'test-key', fromEmail: 'contact@bytesfx.test', fromName: 'BytesFX' }) });
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    ADMIN_EMAILS: 'boss@bytesfx.test', ALLOWED_ORIGINS: 'https://web.test', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs',
    FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/', FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/' };

// The clock: each code an app shows belongs to a 30-second step; tests move time on
const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;
const later = (ms) => { shift += ms; };

// Google and the mail service, played here
let google = { id: 'g-client', email: 'client@shop.test', verified_email: true, name: 'Cleo', picture: '' };
const sent = [];
globalThis.fetch = async (u, opt = {}) => {
    u = String(u);
    if (u.startsWith('https://api.resend.com/')) { const b = JSON.parse(opt.body); sent.push({ to: b.to[0], subject: b.subject, html: b.html }); return new Response('{}'); }
    if (u.includes('dns-query')) throw new Error('no DNS in this suite');
    return /token/i.test(u.split('?')[0]) ? new Response(JSON.stringify({ access_token: 'a' })) : new Response(JSON.stringify(google));
};
// Work the worker hands to waitUntil (the account emails) is collected and awaited before mail is checked
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); } };
const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };

const jar = new Map();
const keepCookies = (r) => { for (const sc of r.headers.getSetCookie?.() || []) { const [pair, ...attrs] = sc.split(';'); const [k, v] = pair.split('='); if (attrs.some(a => /max-age=0\b/i.test(a)) || v === '') jar.delete(k.trim()); else jar.set(k.trim(), v); } };
let ip = 0;
const call = async (m, path, body, bearer, extra = {}) => {
    const h = { 'CF-Connecting-IP': `10.9.2.${++ip % 250}`, Origin: 'https://web.test', ...(body !== undefined && body !== null && { 'Content-Type': 'application/json' }), ...extra };
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await mod.__app.fetch(new Request('http://x' + path, { method: m, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, ctx);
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
const totp = (secret) => totpAt(secret, Math.floor(Date.now() / 30000));
// A fresh code: the clock moves one step first, as a real app shows a new code every 30 seconds
const nextCode = async (secret) => { later(30000); return totp(secret); };

const session = async (payload, sid) => { kv.set(payload.userId ? `active_session:${payload.userId}` : 'active_session:admin', { value: sid }); return mod.signJWT({ ...payload, sessionId: sid }, env.JWT_SECRET, 3600); };
const twofa = (id) => db.prepare('SELECT * FROM user_2fa WHERE user_id = ?').get(id) || {};
const secretOf = (uri) => new URL(uri.replace('otpauth://', 'https://')).searchParams.get('secret');

await I.ensureAccountSchema(env);
// The admin has 2FA, as every admin does
const ADMIN_SECRET = 'JBSWY3DPEHPK3PXP';
db.prepare('INSERT INTO user_2fa (user_id, secret, enabled) VALUES (7, ?, 1)').run(ADMIN_SECRET);

// ── Task 1: a client turns 2FA on and off ──
let cleo = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-cleo');
const boss = await session({ role: 'admin', clientId: 'agency_demo', userId: 7 }, 'sid-boss');

// A browser remembered before 2FA was turned on (an old trust)
const OLD_TRUST = '00000000-0000-4000-8000-000000000001';
kv.set(`device:${OLD_TRUST}`, { value: '9', metadata: { at: Date.now() - 1000 } });

let [st, j] = await call('POST', '/api/account/2fa/enable/start', {}, boss);
ok('an admin cannot use the client turn-on (admins set 2FA up at sign-in)', st === 403, `${st} ${JSON.stringify(j)}`);

[st, j] = await call('POST', '/api/account/2fa/enable/start', {}, cleo);
ok('a client with a recent sign-in starts turning 2FA on and gets an otpauth link', st === 200 && /^otpauth:\/\/totp\//.test(j.uri || '') && j.secret === secretOf(j.uri), `${st} ${JSON.stringify(j)}`);
const CLEO_SECRET = j.secret;

[st, j] = await call('POST', '/api/account/2fa/enable/confirm', { code: '000000' }, cleo);
ok('a wrong code does not turn it on', st === 400 && !twofa(9).enabled, `${st} ${JSON.stringify(j)}`);

sent.length = 0;
const firstCode = await nextCode(CLEO_SECRET);
[st, j] = await call('POST', '/api/account/2fa/enable/confirm', { code: firstCode }, cleo);
await settle();
ok('the right code turns it on: 10 recovery codes, enabled, a new epoch, the pending secret gone',
    st === 200 && Array.isArray(j.codes) && j.codes.length === 10 && twofa(9).enabled === 1 && twofa(9).epoch > 0 && !kv.has('totp:enable-secret:9'),
    `${st} ${JSON.stringify(j)} ${JSON.stringify(twofa(9))}`);
ok('  and the client is emailed, with no code in the email', sent.length === 1 && sent[0].to === 'client@shop.test' && !/\b\d{6}\b/.test(sent[0].html) && !sent[0].html.includes(firstCode), JSON.stringify(sent.map(m => m.to + ': ' + m.subject)));

[st, j] = await call('POST', '/api/account/2fa/recovery', { code: firstCode }, cleo);
ok('the code used to turn it on cannot be used again ("just used")', st === 401 && /just used/i.test(j.error || ''), `${st} ${JSON.stringify(j)}`);

[st, j] = await call('POST', '/api/account/2fa/enable/start', {}, cleo);
ok('turning on again while it is on is refused', st === 409, `${st} ${JSON.stringify(j)}`);

[st, j] = await call('POST', '/api/account/device-status', { trustToken: OLD_TRUST }, cleo);
ok('a browser remembered before 2FA was turned on is no longer remembered', st === 200 && j.trustedForMe === false, `${st} ${JSON.stringify(j)}`);

// A stolen session cannot do without the code (Review Focus 5)
[st, j] = await call('POST', '/api/account/2fa/recovery', { code: '000000' }, cleo);
ok('new recovery codes with a wrong code are refused', st === 401, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('POST', '/api/account/2fa/replace/start', {}, cleo);
const newAppSecret = j.secret;
[st, j] = await call('POST', '/api/account/2fa/replace/confirm', { code: '', newCode: await totp(newAppSecret) }, cleo);
ok('replacing the authenticator with no current code is refused', st >= 400 && st < 500 && twofa(9).secret === CLEO_SECRET, `${st} ${JSON.stringify(j)}`);

// Turning it off
db.prepare('UPDATE user_2fa SET inapp_fails = 0 WHERE user_id = 9').run();
[st, j] = await call('POST', '/api/account/2fa/disable', { code: '000000' }, cleo);
ok('turning off with a wrong code is refused and counted', st === 401 && twofa(9).enabled === 1 && twofa(9).inapp_fails === 1, `${st} ${JSON.stringify(j)} ${twofa(9).inapp_fails}`);
[st, j] = await call('POST', '/api/account/2fa/disable', {}, cleo);
ok('turning off with no code is refused', st >= 400 && st < 500 && twofa(9).enabled === 1, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('POST', '/api/account/2fa/disable', { code: await nextCode(ADMIN_SECRET) }, boss);
ok('an admin cannot turn 2FA off, even with a right code', st === 403 && twofa(7).enabled === 1, `${st} ${JSON.stringify(j)}`);

sent.length = 0;
const epochBefore = twofa(9).epoch;
later(5);
[st, j] = await call('POST', '/api/account/2fa/disable', { code: await nextCode(CLEO_SECRET) }, cleo);
await settle();
const off = twofa(9);
ok('the right code turns it off: secret and codes cleared, counters reset, a new epoch',
    st === 200 && off.enabled === 0 && off.secret === null && off.recovery_json === '[]' && off.inapp_fails === 0 && off.epoch > epochBefore,
    `${st} ${JSON.stringify(j)} ${JSON.stringify(off)}`);
ok('  and the client is emailed', sent.length === 1 && sent[0].to === 'client@shop.test', JSON.stringify(sent.map(m => m.subject)));

[st, j] = await call('POST', '/api/account/2fa/disable', { code: '000000' }, cleo);
ok('turning off when it is already off says so, and counts nothing', st === 400 && twofa(9).inapp_fails === 0, `${st} ${JSON.stringify(j)} ${twofa(9).inapp_fails}`);

// Turning on needs a recent sign-in, at the start and at the confirm
[st, j] = await call('POST', '/api/account/2fa/enable/start', {}, cleo);
const secret2 = j.secret;
later(20 * 60 * 1000);
const oldCleo = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-cleo-2'); // signed in now...
later(20 * 60 * 1000);                                                                            // ...and it is 20 minutes later
[st, j] = await call('POST', '/api/account/2fa/enable/confirm', { code: await totp(secret2) }, oldCleo);
ok('confirming without a recent sign-in asks to sign in again', st === 403 && j.reauth === true && !twofa(9).enabled, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('POST', '/api/account/2fa/enable/start', {}, oldCleo);
ok('starting without a recent sign-in asks to sign in again', st === 403 && j.reauth === true, `${st} ${JSON.stringify(j)}`);
