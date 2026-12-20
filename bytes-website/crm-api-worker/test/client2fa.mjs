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
// A one-shot hook: run fn just before the next statement matching `match`, as another request landing there would
let interpose = null;
const prep = (sql) => {
    let a = [];
    const o = {
        bind: (...x) => { a = x; return o; },
        all: async () => ({ results: db.prepare(sql).all(...a) }),
        first: async () => db.prepare(sql).get(...a) ?? null,
        run: async () => { if (interpose?.match.test(sql)) { const f = interpose.fn; interpose = null; f(); } const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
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

// ── Task 2: every client sign-in asks for the code when 2FA is on ──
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
const grantOf = (g) => JSON.parse(kv.get(`session_grant:${g}`)?.value || 'null');
const pendingOf = (pid) => JSON.parse(kv.get(`pending_2fa:${pid}`)?.value || 'null');
const trustNow = (userId) => { later(1); const t = crypto.randomUUID(); kv.set(`device:${t}`, { value: String(userId), metadata: { at: Date.now() } }); return t; };
const verifyCode = (s, code, extra = {}) => call('POST', '/api/auth/totp/user-verify', { pid: s.pid, code, nonce: s.nonce, ...extra });
const emailLink = (email = 'client@shop.test') => { const t = crypto.randomUUID(); kv.set(`email_link:${t}`, { value: JSON.stringify({ kind: 'signin', email }) }); return t; };
const turnOn = (userId, secret) => { later(5); db.prepare('UPDATE user_2fa SET secret = ?, enabled = 1, epoch = ?, last_step = 0, signin_fails = 0, signin_paused_until = 0, pause_level = 0 WHERE user_id = ?').run(secret, Date.now(), userId); };
jar.clear();

// 2FA off (Task 1 turned it off): a client signs in as before
let s = await signIn();
ok('a client with 2FA off signs in with Google as before', !!s.grant && grantOf(s.grant)?.role === 'client', JSON.stringify(s));
let [lst, lj] = await call('POST', '/api/auth/email-signin', { token: emailLink(), nonce: 'a'.repeat(32) });
ok('  and with an emailed link', lst === 200 && !!lj.sessionGrant, `${lst} ${JSON.stringify(lj)}`);

// A browser remembered while 2FA was off, then 2FA on
const BEFORE_ON = trustNow(9);
const C_SECRET = 'CCCCCCCCDDDDDDDD'; // a made-up test secret, low-entropy on purpose (not a credential)
turnOn(9, C_SECRET);
jar.clear();
s = await signIn();
const rec = pendingOf(s.pid);
ok('with 2FA on, Google sign-in asks for the code', s.step === 'verify-2fa' && !s.grant && rec?.role === 'client' && rec?.clientId === 'c_shop' && rec?.userId === 9 && rec?.purpose === 'verify', `${JSON.stringify(s)} ${JSON.stringify(rec)}`);
jar.clear();
s = await signIn(BEFORE_ON);
ok('a browser remembered before 2FA was turned on is asked too', s.step === 'verify-2fa' && !s.grant, JSON.stringify(s));
jar.clear();
const CURRENT = trustNow(9);
s = await signIn(CURRENT);
ok('a browser remembered since 2FA was turned on skips the code', !!s.grant && grantOf(s.grant)?.role === 'client', JSON.stringify(s));

// The provider's own record is not the email's record (Review Focus 7)
db.prepare("INSERT INTO users (id, social_id, provider, email, name) VALUES (10, 'g-cleo-alt', 'google', 'cleo-alt@shop.test', 'Cleo')").run();
google = { id: 'g-cleo-alt', email: 'client@shop.test', verified_email: true, name: 'Cleo', picture: '' };
jar.clear();
s = await signIn();
ok('a Google account whose record differs from the email\'s still meets the email\'s 2FA', s.step === 'verify-2fa' && !s.grant && pendingOf(s.pid)?.userId === 9, `${JSON.stringify(s)} ${JSON.stringify(pendingOf(s.pid))}`);
const trust10 = trustNow(10);
jar.clear();
s = await signIn(trust10);
ok('  and a trust for that other record does not skip it', s.step === 'verify-2fa' && !s.grant, JSON.stringify(s));
google = { id: 'g-client', email: 'client@shop.test', verified_email: true, name: 'Cleo', picture: '' };

// The emailed link (Review Focus 1)
let tok = emailLink();
[lst, lj] = await call('POST', '/api/auth/email-signin', { token: tok, nonce: 'b'.repeat(32) });
ok('with 2FA on, an emailed link asks for the code, gives no session, and is spent', lst === 200 && lj.step === 'verify-2fa' && !!lj.pid && !lj.sessionGrant && !kv.has(`email_link:${tok}`) && pendingOf(lj.pid)?.role === 'client', `${lst} ${JSON.stringify(lj)}`);
const linkPid = lj.pid;
[lst, lj] = await call('POST', '/api/auth/email-signin', { token: emailLink(), nonce: 'b'.repeat(32), trustToken: CURRENT });
ok('  a current trust for this client skips the code', lst === 200 && !!lj.sessionGrant, `${lst} ${JSON.stringify(lj)}`);
[lst, lj] = await call('POST', '/api/auth/email-signin', { token: emailLink(), nonce: 'b'.repeat(32), trustToken: trustNow(7) });
ok('  another user\'s trust does not', lst === 200 && lj.step === 'verify-2fa' && !lj.sessionGrant, `${lst} ${JSON.stringify(lj)}`);

// The end of a sign-up for a user who already has 2FA
const setup = crypto.randomUUID();
kv.set(`setup:${setup}`, { value: JSON.stringify({ clientId: 'c_shop', userId: 9, nonce: 'c'.repeat(32), provider: 'email' }) });
[lst, lj] = await call('POST', '/api/register-session', { setupToken: setup });
ok('the end of a sign-up gives no session to a user whose 2FA is on', lst === 200 && !lj.sessionGrant, `${lst} ${JSON.stringify(lj)}`);

// The code screen, for a client
let [vst, vj] = await call('POST', '/api/auth/totp/user-verify', { pid: linkPid, code: await nextCode(C_SECRET), nonce: 'b'.repeat(32), rememberDevice: true });
ok('the right code signs the client in, as a client, and can remember the device', vst === 200 && vj.role === 'client' && vj.clientId === 'c_shop' && !!vj.sessionToken && !!vj.deviceTrustToken, `${vst} ${JSON.stringify(vj)}`);

jar.clear();
s = await signIn();
const codes = await I.newRecoveryCodes(env, 9);
sent.length = 0;
[vst, vj] = await verifyCode(s, codes[0]);
await settle();
ok('a recovery code signs a client in, and the client is emailed', vst === 200 && vj.role === 'client' && sent.some(m => m.to === 'client@shop.test' && /recovery code/i.test(m.subject)), `${vst} ${JSON.stringify(vj)} ${JSON.stringify(sent.map(m => m.subject))}`);
jar.clear();
s = await signIn();
[vst, vj] = await verifyCode(s, codes[0]);
ok('  and that recovery code works once', vst === 401, `${vst} ${JSON.stringify(vj)}`);

// Three wrong client codes: the admin's 24-hour lock is not for clients
jar.clear();
s = await signIn();
for (let i = 0; i < 3; i++) await verifyCode(s, '000000');
ok('three wrong client codes write no admin lock', !kv.has('totp:locked:9') && !kv.has('totp:attempts:9'), JSON.stringify([...kv.keys()].filter(k => k.startsWith('totp:'))));

// A record that is not what it says (Review Focus 6)
const forge = (data) => { const pid = crypto.randomUUID(); kv.set(`pending_2fa:${pid}`, { value: JSON.stringify({ provider: 'google', nonce: 'd'.repeat(32), ...data }) }); return { pid, nonce: 'd'.repeat(32) }; };
[vst, vj] = await verifyCode(forge({ userId: 9, email: 'client@shop.test', purpose: 'verify', role: 'client', clientId: 'c_other' }), await nextCode(C_SECRET));
ok('a client record whose client no longer matches its email is refused', vst === 401 && !vj.sessionToken, `${vst} ${JSON.stringify(vj)}`);
[vst, vj] = await verifyCode(forge({ userId: 9, email: 'client@shop.test', purpose: 'setup', role: 'client', clientId: 'c_shop' }), await nextCode(C_SECRET));
ok('a client record for setting 2FA up is refused', vst === 401 && !vj.sessionToken, `${vst} ${JSON.stringify(vj)}`);
[vst, vj] = await verifyCode(forge({ userId: 9, email: 'client@shop.test', purpose: 'verify', role: 'admin', clientId: 'agency_demo' }), await nextCode(C_SECRET));
ok('a client\'s address in an admin record never becomes an admin session', vst === 401 && !vj.sessionToken, `${vst} ${JSON.stringify(vj)}`);
[vst, vj] = await verifyCode(forge({ userId: 7, email: 'boss@bytesfx.test', purpose: 'verify', role: 'client', clientId: 'c_shop' }), await nextCode(ADMIN_SECRET));
ok('an admin\'s address in a client record never becomes a client session', vst === 401 && !vj.sessionToken, `${vst} ${JSON.stringify(vj)}`);

// The client is deleted while the code screen is open; then a reset clears 2FA while it is open
jar.clear();
s = await signIn();
db.prepare("DELETE FROM crm_settings WHERE client_id = 'c_shop'").run();
[vst, vj] = await verifyCode(s, await nextCode(C_SECRET));
ok('no session for a client deleted meanwhile', vst === 401 && !vj.sessionToken, `${vst} ${JSON.stringify(vj)}`);
db.prepare("INSERT INTO crm_settings (client_id) VALUES ('c_shop')").run();
jar.clear();
s = await signIn();
db.prepare('UPDATE user_2fa SET secret = NULL, enabled = 0 WHERE user_id = 9').run();
[vst, vj] = await verifyCode(s, await nextCode(C_SECRET));
ok('a code screen whose 2FA was cleared meanwhile says sign in again (not an error)', vst === 401 && /log in again|sign in again/i.test(vj.error || ''), `${vst} ${JSON.stringify(vj)}`);
turnOn(9, C_SECRET);

// ── Task 3: wrong codes pause a client's code entry, longer each time ──
const MIN = 60 * 1000, HOUR = 60 * MIN;
const wrongs = async (count) => { let last; jar.clear(); const t = await signIn(); for (let i = 0; i < count; i++) last = await verifyCode(t, '000000'); return last; };
const pausedFor = () => twofa(9).signin_paused_until - Date.now();
turnOn(9, C_SECRET);
const REMEMBERED = trustNow(9); // remembered since 2FA was (last) turned on
sent.length = 0;
let [pst, pj] = await wrongs(4);
ok('four wrong codes are each refused, with no pause yet', pst === 401 && twofa(9).signin_paused_until === 0, `${pst} ${JSON.stringify(pj)} ${JSON.stringify(twofa(9))}`);
[pst, pj] = await verifyCode(await (async () => { jar.clear(); return signIn(); })(), '000000');
await settle();
ok('the fifth wrong code pauses code entry for 15 minutes, and the client is emailed', pst === 429 && pj.locked === true && Math.abs(pausedFor() - 15 * MIN) < 5000 && /15 minutes/.test(pj.error || '') && sent.some(m => m.to === 'client@shop.test' && /paused/i.test(m.subject)), `${pst} ${JSON.stringify(pj)} ${pausedFor()} ${JSON.stringify(sent.map(m => m.subject))}`);
ok('  the email says what happened, and not "replace your authenticator"', sent.some(m => /paused/i.test(m.subject) && /password/i.test(m.html) && !/replace your authenticator/i.test(m.html)), sent.map(m => m.html).join(' | ').slice(0, 300));
jar.clear();
s = await signIn();
[pst, pj] = await verifyCode(s, await nextCode(C_SECRET));
ok('while paused, even the right code is refused', pst === 429 && !pj.sessionToken, `${pst} ${JSON.stringify(pj)}`);

// A pause blocks code entry only (Review Focus 3)
jar.clear();
s = await signIn(REMEMBERED);
ok('while paused, a remembered device still signs in', !!s.grant, JSON.stringify(s));
[lst, lj] = await call('POST', '/api/auth/email-signin', { token: emailLink(), nonce: 'e'.repeat(32), trustToken: REMEMBERED });
ok('  and so does an emailed link on a remembered device', lst === 200 && !!lj.sessionGrant, `${lst} ${JSON.stringify(lj)}`);
cleo = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-cleo-3');
[pst, pj] = await call('POST', '/api/account/2fa/recovery', { code: await nextCode(C_SECRET) }, cleo);
ok('  and a signed-in client can still use their code in Account settings', pst === 200 && pj.codes?.length === 10, `${pst} ${JSON.stringify(pj)}`);

// The pause ends; the next pauses are longer: 1 hour, 4 hours, then 24 hours
later(15 * MIN + 1000);
[pst] = await wrongs(5);
ok('after the first pause, five more wrong codes pause for 1 hour', pst === 429 && Math.abs(pausedFor() - HOUR) < 5000, `${pst} ${pausedFor()}`);
later(HOUR + 1000);
[pst] = await wrongs(5);
ok('  then 4 hours', pst === 429 && Math.abs(pausedFor() - 4 * HOUR) < 5000, `${pst} ${pausedFor()}`);
later(4 * HOUR + 1000);
[pst, pj] = await wrongs(5);
ok('  then 24 hours, said in hours', pst === 429 && Math.abs(pausedFor() - 24 * HOUR) < 5000 && /24 hours/.test(pj.error || ''), `${pst} ${pausedFor()} ${JSON.stringify(pj)}`);
later(24 * HOUR + 1000);
[pst] = await wrongs(5);
ok('  and 24 hours again after that', pst === 429 && Math.abs(pausedFor() - 24 * HOUR) < 5000, `${pst} ${pausedFor()}`);

// A success resets the level
later(24 * HOUR + 1000);
jar.clear();
s = await signIn();
[pst, pj] = await verifyCode(s, await nextCode(C_SECRET));
ok('the right code after a pause signs in and resets the pauses', pst === 200 && twofa(9).pause_level === 0 && twofa(9).signin_fails === 0, `${pst} ${JSON.stringify(twofa(9))}`);
[pst] = await wrongs(5);
ok('  so the next pause is 15 minutes again', pst === 429 && Math.abs(pausedFor() - 15 * MIN) < 5000, `${pst} ${pausedFor()}`);

// Codes sent at once each take a place in the count: the right code sent 10th is not accepted
later(15 * MIN + 1000);
db.prepare('UPDATE user_2fa SET pause_level = 0 WHERE user_id = 9').run();
jar.clear();
s = await signIn();
const rightCode = await nextCode(C_SECRET);
const burst = await Promise.all([...Array(9).fill('000000'), rightCode].map(code => verifyCode(s, code)));
ok('ten codes at once check at most five: the right code sent tenth is not accepted', burst.every(([x]) => x !== 200) && burst.filter(([x]) => x === 401).length <= 5, burst.map(([x]) => x).join(','));
later(30 * MIN);
db.prepare('UPDATE user_2fa SET pause_level = 0, signin_fails = 0, signin_paused_until = 0 WHERE user_id = 9').run();

// Review: a count left past the limit with no pause (two codes at once, or a fault between the count and the
// pause) must not lock the client out for good: it becomes a pause, and the client can sign in after it
jar.clear();
s = await signIn();
db.prepare('UPDATE user_2fa SET signin_fails = 5, signin_paused_until = 0 WHERE user_id = 9').run();
const [stuckSt, stuckJ] = await verifyCode(s, '000000');
ok('a sign-in count stuck past the limit turns into a pause with an end', stuckSt === 429 && stuckJ.pausedUntil > Date.now() && twofa(9).signin_fails === 0, `${stuckSt} ${JSON.stringify(stuckJ)} ${JSON.stringify(twofa(9))}`);
later(15 * MIN + 1000);
jar.clear();
s = await signIn();
const [afterSt] = await verifyCode(s, await nextCode(C_SECRET));
ok('  and after the pause the right code signs in', afterSt === 200, String(afterSt));

jar.clear(); // the sign-in above left its session cookie, which would stand in for this test session
const fresh = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-fresh');
db.prepare('UPDATE user_2fa SET inapp_fails = 5, inapp_paused_until = 0 WHERE user_id = 9').run();
[st, j] = await call('POST', '/api/account/2fa/disable', { code: await nextCode(C_SECRET) }, fresh);
ok('an in-app count stuck past the limit turns into a 15-minute pause', st === 429 && twofa(9).inapp_paused_until > Date.now() && twofa(9).inapp_fails === 0, `${st} ${JSON.stringify(j)} ${JSON.stringify(twofa(9))}`);
later(15 * MIN + 1000);
const fresh2 = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-fresh-2');
[st, j] = await call('POST', '/api/account/2fa/disable', { code: await nextCode(C_SECRET) }, fresh2);
ok('  and after it the right code works (2FA turned off)', st === 200 && !twofa(9).enabled, `${st} ${JSON.stringify(j)}`);

// Review: "Turn on" pressed twice sends the same code twice: only one may turn it on, so the recovery codes
// the page shows are the ones the account has
[st, j] = await call('POST', '/api/account/2fa/enable/start', {}, fresh2);
const raceSecret = j.secret;
const raceCode = await nextCode(raceSecret);
const both = await Promise.all([1, 2].map(() => call('POST', '/api/account/2fa/enable/confirm', { code: raceCode }, fresh2)));
ok('two "Turn on" confirms at once: exactly one turns it on, the other is told it is already on',
    both.filter(([x]) => x === 200).length === 1 && both.filter(([x]) => x === 409).length === 1, both.map(([x, y]) => `${x} ${JSON.stringify(y).slice(0, 60)}`).join(' | '));
const winner = both.find(([x]) => x === 200)?.[1];
const stored = JSON.parse(twofa(9).recovery_json || '[]');
const shownHashes = await Promise.all((winner?.codes || []).map(code => I.recoveryHash(env, I.normaliseRecovery(code))));
ok('  and the codes it showed are the ones stored', stored.length === 10 && shownHashes.every(h => stored.includes(h)), `${stored.length} ${shownHashes.length}`);
await settle();

// aramid llm/a07: a code read and checked just before a reset or turn-off lands must not succeed after it, since
// the reset ends the session of anyone who took the account over
const revoke = () => { db.prepare("UPDATE user_2fa SET secret = NULL, enabled = 0, recovery_json = '[]', epoch = ?, last_step = 0 WHERE user_id = 9").run(Date.now() + 1); kv.delete('totp:secret:9'); kv.delete('active_session:9'); };
const staleCode = await nextCode(raceSecret);
interpose = { match: /SET last_step = \?/, fn: revoke };
const stale = await I.acceptCode(env, 9, staleCode);
ok('a code checked just before a reset is refused after it (not taken as the code)', stale === null && interpose === null, String(stale));
ok('  and the reset stands: 2FA stays off', !twofa(9).enabled && !twofa(9).secret, JSON.stringify(twofa(9)).slice(0, 80));

// The same for a secret still in KV (set up before 2FA moved to D1): a reset landing while it moves must not put it back
const KV_SECRET = 'AAAAAAAAAAAAAAAA';
kv.set('totp:secret:9', { value: KV_SECRET });
const kvCode = await nextCode(KV_SECRET);
interpose = { match: /INSERT INTO user_2fa \(user_id, secret, enabled, last_step\)/, fn: revoke };
const moved = await I.acceptCode(env, 9, kvCode);
ok('a KV secret reset while it moves to D1 is not put back (2FA stays off)', moved === null && interpose === null && !twofa(9).enabled && !twofa(9).secret, `${moved} ${JSON.stringify(twofa(9)).slice(0, 80)}`);

// Without a reset, both still work: the KV secret moves on its first code, and a code is taken once
kv.set('totp:secret:9', { value: KV_SECRET });
const kvCode2 = await nextCode(KV_SECRET);
const movedOk = await I.acceptCode(env, 9, kvCode2);
ok('  a KV secret still moves to D1 on its first code', movedOk === 'totp' && twofa(9).enabled === 1 && twofa(9).secret === KV_SECRET && !kv.has('totp:secret:9'), String(movedOk));
const again = await I.acceptCode(env, 9, kvCode2);
ok('  and the same code again is "used", not wrong', again === 'used', String(again));
const nextOk = await I.acceptCode(env, 9, await nextCode(KV_SECRET));
ok('  and the next code is taken', nextOk === 'totp', String(nextOk));

// P1: a client whose secret is only in KV (no user_2fa row yet) is counted like anyone else: a wrong code is
// refused as wrong, not as "too many", and the right one signs in and moves the secret to D1
db.prepare('DELETE FROM user_2fa WHERE user_id = 9').run();
kv.set('totp:secret:9', { value: KV_SECRET });
jar.clear();
const kvOnly = await signIn();
ok('P1: a KV-only client is asked for the code at sign-in', kvOnly.step === 'verify-2fa' && !!kvOnly.pid, JSON.stringify(kvOnly));
const [p1w, p1wj] = await verifyCode(kvOnly, '000000');
ok('P1:   a wrong code is refused as wrong (401), not as too many (429)', p1w === 401, `${p1w} ${JSON.stringify(p1wj)}`);
const [p1r, p1rj] = await verifyCode(kvOnly, await nextCode(KV_SECRET));
ok('P1:   the right code signs in and the secret moves to D1', p1r === 200 && !!(p1rj.token || p1rj.sessionGrant || p1rj.success) && twofa(9).secret === KV_SECRET && !kv.has('totp:secret:9'), `${p1r} ${JSON.stringify(p1rj).slice(0, 120)}`);

// M3: the same first code used twice at once while a KV secret moves to D1: the one that loses the move is
// told the code was used, not counted as a wrong one
db.prepare('UPDATE user_2fa SET secret = NULL, enabled = 0 WHERE user_id = 9').run();
kv.set('totp:secret:9', { value: KV_SECRET });
const m3Code = await nextCode(KV_SECRET);
const m3Step = Math.floor(Date.now() / 30000);
interpose = { match: /INSERT INTO user_2fa \(user_id, secret, enabled, last_step\)/, fn: () => { db.prepare('UPDATE user_2fa SET secret = ?, enabled = 1, last_step = ? WHERE user_id = 9').run(KV_SECRET, m3Step); kv.delete('totp:secret:9'); } };
const m3 = await I.acceptCode(env, 9, m3Code);
ok('M3: the loser of a double first use is told "used", not "wrong"', m3 === 'used' && interpose === null, String(m3));

// M3b: two different recovery codes at once: both are good, so both work
const m3bCodes = await I.newRecoveryCodes(env, 9);
const hashA = await I.recoveryHash(env, I.normaliseRecovery(m3bCodes[0])), hashB = await I.recoveryHash(env, I.normaliseRecovery(m3bCodes[1]));
interpose = { match: /SET recovery_json = \? WHERE user_id = \? AND recovery_json = \?/, fn: () => {
    const list = JSON.parse(twofa(9).recovery_json).filter(h => h !== hashA);
    db.prepare('UPDATE user_2fa SET recovery_json = ? WHERE user_id = 9').run(JSON.stringify(list));
} };
const m3b = await I.acceptCode(env, 9, m3bCodes[1]);
const left = JSON.parse(twofa(9).recovery_json);
ok('M3b: a recovery code used while another is being spent still works, and both are spent', m3b === 'recovery' && left.length === 8 && !left.includes(hashA) && !left.includes(hashB), `${m3b} ${left.length}`);

// M7: recovery codes can have their own key (RECOVERY_KEY), so changing JWT_SECRET does not void them. Codes
// made before the key was set keep working while JWT_SECRET is unchanged
const oldCodes = await I.newRecoveryCodes(env, 9); // no RECOVERY_KEY yet: made under JWT_SECRET
const withKey = { ...env, RECOVERY_KEY: 'rk' };
ok('M7: with RECOVERY_KEY set, a code made before it still works', (await I.acceptCode(withKey, 9, oldCodes[0])) === 'recovery');
const newCodes = await I.newRecoveryCodes(withKey, 9);
const rotated = { ...withKey, JWT_SECRET: 'rotated' };
ok('M7: codes made with RECOVERY_KEY still work after JWT_SECRET changes', (await I.acceptCode(rotated, 9, newCodes[0])) === 'recovery');
ok('M7:   and each still works once', (await I.acceptCode(rotated, 9, newCodes[0])) === null);

// M8: userForEmail racing another sign-up for the same address returns that record instead of throwing
db.prepare("INSERT OR IGNORE INTO users (id, social_id, provider, email, name) VALUES (30, 'g-other', 'google', 'other@shop.test', '')").run();
interpose = { match: /INSERT INTO users \(social_id/, fn: () => db.prepare("INSERT INTO users (id, social_id, provider, email, name) VALUES (31, 'g-race', 'google', 'race@shop.test', '')").run() };
let m8;
try { m8 = await I.userForEmail(env, 'Race@Shop.test'); } catch (err) { m8 = `threw: ${err?.message || err}`; }
ok('M8: userForEmail racing another sign-up returns the record that won', m8 === 31 && interpose === null, String(m8));

// M8: migration 0006 makes one user per address whatever its case, and can run twice
{
    const { readFileSync } = await import('node:fs');
    let sql = '';
    try { sql = readFileSync(new URL('../../migrations/0006_minors.sql', import.meta.url), 'utf8'); } catch { sql = ''; }
    const m = new DatabaseSync(':memory:');
    m.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER)');
    let applied = !!sql;
    try { m.exec(sql); m.exec(sql); } catch { applied = false; }
    m.exec("INSERT INTO users (social_id, email) VALUES ('a', 'Mixed@Case.test')");
    let dupRefused = false;
    try { m.exec("INSERT INTO users (social_id, email) VALUES ('b', 'mixed@case.test')"); } catch { dupRefused = true; }
    m.exec("INSERT INTO users (social_id, email) VALUES ('c', NULL)"); m.exec("INSERT INTO users (social_id, email) VALUES ('d', NULL)");
    const hasUploads = !!m.prepare("SELECT 1 FROM sqlite_master WHERE name = 'avatar_uploads'").get();
    ok('M8: 0006 applies twice, refuses a second user for one address in another case, allows several without one, and makes avatar_uploads', applied && dupRefused && hasUploads, `${applied} ${dupRefused} ${hasUploads}`);
}

// ── A 6-digit code typed the way authenticator apps show it ("123 456") is the same code ──
// Found on the live site on 2026-12-20: a right code typed with the space was refused as "not right" and
// counted as a wrong guess. User 9 has KV_SECRET in D1 here.
const spaced = (code, sep = ' ') => `${code.slice(0, 3)}${sep}${code.slice(3)}`;
db.prepare('UPDATE user_2fa SET inapp_fails = 0, inapp_paused_until = 0 WHERE user_id = 9').run();
const s1 = await nextCode(KV_SECRET);
const s1Taken = await I.acceptCode(env, 9, spaced(s1));
ok('S1: a right code typed with a space in the middle is taken', s1Taken === 'totp', String(s1Taken));
const s1Again = await I.acceptCode(env, 9, s1);
ok('S1:   it is one code however it is typed: without the space it is then "used", not taken a second time', s1Again === 'used', String(s1Again));
const s1Hyphen = await I.acceptCode(env, 9, ` ${spaced(await nextCode(KV_SECRET), '-')} `);
ok('S1:   with a hyphen, and spaces around it, it is taken too', s1Hyphen === 'totp', String(s1Hyphen));
const s2 = await nextCode(KV_SECRET);
const s2Wrong = await I.acceptCode(env, 9, spaced(s2.slice(0, 5) + ((Number(s2[5]) + 1) % 10)));
const s2Seven = await I.acceptCode(env, 9, `${spaced(s2)}1`);
ok('S1:   a wrong code is still wrong with a space, and so are seven digits', s2Wrong === null && s2Seven === null, `${s2Wrong} ${s2Seven}`);
// Only spaces and hyphens are left out. Any other character typed in a right code makes it a wrong one
const s3 = await nextCode(KV_SECRET);
const s3Junk = [];
for (const mark of ['a', '.']) s3Junk.push(await I.acceptCode(env, 9, spaced(s3, mark)));
ok('S1:   a letter or a dot typed inside a right code makes it wrong', s3Junk.every(r => r === null), s3Junk.join());
const s3Plain = await I.acceptCode(env, 9, s3);
const s3Spaced = await I.acceptCode(env, 9, spaced(s3));
ok('S1:   a code taken as plain digits is "used" when typed again with the space, not a wrong guess', s3Plain === 'totp' && s3Spaced === 'used', `${s3Plain} ${s3Spaced}`);
// A recovery code is 8 characters: one with six digits in it is not a 6-digit code
const sixDigitRecovery = 'AB23-4567';
db.prepare('UPDATE user_2fa SET recovery_json = ? WHERE user_id = 9').run(JSON.stringify([await I.recoveryHash(env, I.normaliseRecovery(sixDigitRecovery))]));
const s3Recovery = await I.acceptCode(env, 9, sixDigitRecovery);
ok('S1:   a recovery code with six digits in it is still taken as a recovery code', s3Recovery === 'recovery', String(s3Recovery));

jar.clear();
const spaceUser = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-space');
[st, j] = await call('POST', '/api/account/2fa/recovery', { code: spaced(await nextCode(KV_SECRET)) }, spaceUser);
await settle();
ok('S2: in the dashboard, a right code typed with a space works', st === 200 && Array.isArray(j.codes), `${st} ${JSON.stringify(j).slice(0, 80)}`);
[st, j] = await call('POST', '/api/account/2fa/replace/start', {}, spaceUser);
const spaceNewApp = j.secret;
[st, j] = await call('POST', '/api/account/2fa/replace/confirm', { code: spaced(await nextCode(KV_SECRET)), newCode: spaced(await totp(spaceNewApp)) }, spaceUser);
await settle();
ok('S3: replacing the authenticator takes the old app\'s code and the new app\'s code, both typed with a space',
    st === 200 && !!spaceNewApp && twofa(9).secret === spaceNewApp, `${st} ${JSON.stringify(j).slice(0, 80)}`);
// At sign-in, where wrong codes pause code entry
jar.clear();
const spaceSignIn = await signIn();
const [s4, s4j] = await verifyCode(spaceSignIn, spaced(await nextCode(spaceNewApp)));
ok('S4: a client signs in with the code typed with a space', spaceSignIn.step === 'verify-2fa' && s4 === 200 && s4j.success === true, `${spaceSignIn.step} ${s4} ${JSON.stringify(s4j).slice(0, 80)}`);
