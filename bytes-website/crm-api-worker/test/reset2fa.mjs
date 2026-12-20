// Account settings PR 2: an admin asks to reset a client's 2FA, and the client approves or declines through a
// link sent to their registered email; deleting a client clears its owners' 2FA, name and photo. The harness
// is test/client2fa.mjs's, with the settings table test/delc.mjs uses and a photo store.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const I = mod.__internals;
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT);
CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
INSERT INTO crm_settings (client_id) VALUES ('c_shop');
INSERT INTO users (id, social_id, provider, email, name) VALUES (7, 'g-boss', 'google', 'boss@bytesfx.test', 'Bea Boss');
INSERT INTO users (id, social_id, provider, email, name) VALUES (9, 'client@shop.test', 'email', 'client@shop.test', 'Cleo');`);
// A one-shot hook: run fn just before the next statement run (alone or in a batch) matching `match`, as
// another request landing there would
let interpose = null;
const exec = (sql, a) => {
    if (interpose?.match.test(sql)) { const f = interpose.fn; interpose = null; f(); }
    const r = db.prepare(sql).run(...a);
    return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
};
const prep = (sql) => {
    let a = [];
    const o = {
        sql, get args() { return a; },
        bind: (...x) => { a = x; return o; },
        all: async () => ({ results: db.prepare(sql).all(...a) }),
        first: async () => db.prepare(sql).get(...a) ?? null,
        run: async () => exec(sql, a),
    };
    return o;
};
// A D1 batch is one transaction: run here in one go, all of it or (when a statement throws) none of it
const batch = async (stmts) => {
    db.exec('BEGIN');
    try { const out = stmts.map(s => exec(s.sql, s.args)); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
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
const files = new Map();
const FILES = { put: async (k, b) => files.set(k, b), get: async k => files.has(k) ? { body: files.get(k) } : null, delete: async ks => [].concat(ks).forEach(k => files.delete(k)) };
const env = { FILES, DB: { prepare: prep, batch }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    ADMIN_EMAILS: 'boss@bytesfx.test,ops@bytesfx.test', ALLOWED_ORIGINS: 'https://web.test', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs',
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
    if (u.startsWith('https://api.resend.com/')) { if (sent.down) return new Response('{"message":"down"}', { status: 500 }); const b = JSON.parse(opt.body); sent.push({ to: b.to[0], subject: b.subject, html: b.html }); return new Response('{}'); }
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

// ── Task 4: an admin asks to reset a client's 2FA; the client approves or declines by email ──
const C_SECRET = 'CCCCCCCCDDDDDDDD'; // a made-up test secret, low-entropy on purpose (not a credential)
const turnOn = (userId, secret) => { later(5); db.prepare(`INSERT INTO user_2fa (user_id, secret, enabled, epoch) VALUES (?, ?, 1, ?)
    ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, enabled = 1, epoch = excluded.epoch, recovery_json = '[]', signin_fails = 0, pause_level = 0, inapp_fails = 0`).run(userId, secret, Date.now()); };
let boss = await session({ role: 'admin', clientId: 'agency_demo', userId: 7 }, 'sid-boss');
const keyAdmin = await session({ role: 'admin', clientId: 'agency_demo' }, 'sid-key');
const cleo = await session({ role: 'client', clientId: 'c_shop', userId: 9 }, 'sid-cleo');
const ask = (code, who = boss, cid = 'c_shop') => call('POST', `/api/admin/clients/${cid}/2fa-reset`, { code }, who);
const linkIn = (m) => (m?.html.match(/twofa_reset=([0-9a-f-]{36})/) || [])[1] || '';
const check = (token) => call('POST', '/api/2fa-reset/check', { token });
const decide = (token, decision) => call('POST', '/api/2fa-reset/decide', { token, decision });
const rows = () => db.prepare("SELECT status FROM twofa_resets WHERE client_id = 'c_shop' ORDER BY created_at").all().map(r => r.status);

let [st, j] = await ask(await nextCode(ADMIN_SECRET));
ok('a client with 2FA off cannot be reset (nothing to reset)', st === 409 && twofa(7).inapp_fails === 0, `${st} ${JSON.stringify(j)} ${twofa(7).inapp_fails}`);
turnOn(9, C_SECRET);
[st, j] = await ask('000000', keyAdmin);
ok('an admin-key session (no user) is told to sign in with Google', st === 403 && /Google/.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
[st, j] = await ask('123456', cleo);
ok('a client cannot ask', st === 403, `${st} ${JSON.stringify(j)}`);
[st, j] = await ask('000000');
ok('the admin\'s wrong code is refused and counted, and nothing is sent', st === 401 && twofa(7).inapp_fails === 1 && sent.length === 0 && rows().length === 0, `${st} ${JSON.stringify(j)}`);

sent.length = 0;
[st, j] = await ask(await nextCode(ADMIN_SECRET));
await settle();
const first = linkIn(sent.find(m => m.to === 'client@shop.test'));
ok('the admin\'s own code sends the owner a link, and the request waits', st === 200 && j.status === 'pending' && !!first && rows().join() === 'pending', `${st} ${JSON.stringify(j)} ${JSON.stringify(sent.map(m => m.to))}`);
ok('  the email has no code in it, and the token is stored only as a hash', !/\b\d{6}\b/.test(sent[0]?.html || '') && !db.prepare('SELECT 1 FROM twofa_resets WHERE token_hash = ?').get(first), '');

[st, j] = await check(first);
[st, j] = await check(first);
ok('opening the link (twice) says what was asked and changes nothing', st === 200 && j.status === 'pending' && !!j.requestedAt && twofa(9).enabled === 1 && rows().join() === 'pending', `${st} ${JSON.stringify(j)}`);
[st, j] = await check('not-a-token');
ok('a malformed token gets the same answer as an expired one', st === 404, `${st} ${JSON.stringify(j)}`);

// Asking again replaces the link
sent.length = 0;
later(1000);
[st] = await ask(await nextCode(ADMIN_SECRET));
await settle();
const second = linkIn(sent.find(m => m.to === 'client@shop.test'));
[st, j] = await decide(first, 'approve');
ok('asking again voids the first link', st === 404 && twofa(9).enabled === 1 && rows().join() === 'replaced,pending', `${st} ${JSON.stringify(j)} ${rows()}`);

// Decline
sent.length = 0;
[st, j] = await decide(second, 'decline');
await settle();
ok('declining changes nothing and tells every admin', st === 200 && twofa(9).enabled === 1 && rows().at(-1) === 'declined' && ['boss@bytesfx.test', 'ops@bytesfx.test'].every(a => sent.some(m => m.to === a && /declined/i.test(m.subject))), `${st} ${JSON.stringify(j)} ${JSON.stringify(sent.map(m => m.to + ' ' + m.subject))}`);
[st, j] = await decide(second, 'approve');
ok('  and that link cannot then approve', st === 404 && twofa(9).enabled === 1, `${st} ${JSON.stringify(j)}`);

// Three requests a day per client; the 4th is refused before the admin's code is spent
const failsBefore = twofa(7).inapp_fails;
[st, j] = await ask(await nextCode(ADMIN_SECRET));
ok('the third request of the day is allowed', st === 200, `${st} ${JSON.stringify(j)}`);
[st, j] = await ask('000000');
ok('a fourth in 24 hours is refused, without counting the admin\'s code', st === 429 && twofa(7).inapp_fails === 0, `${st} ${JSON.stringify(j)} ${twofa(7).inapp_fails} ${failsBefore}`);

// Expiry
later(25 * 3600 * 1000);
boss = await session({ role: 'admin', clientId: 'agency_demo', userId: 7 }, 'sid-boss-2'); // a test session lasts an hour
const third = db.prepare("SELECT token_hash FROM twofa_resets WHERE status = 'pending'").get();
let [lst, lj] = await call('GET', '/api/admin/clients', null, boss);
const entry = (lj.clients || []).find(x => x.clientId === 'c_shop');
ok('the client list shows 2FA on and an expired request', lst === 200 && entry?.twoFactorOn === true && entry?.reset?.status === 'expired', `${lst} ${JSON.stringify(entry)}`);

// Approve, and two approves at once
sent.length = 0;
[st] = await ask(await nextCode(ADMIN_SECRET));
await settle();
const fresh = linkIn(sent.find(m => m.to === 'client@shop.test'));
[st, j] = await check(fresh);
ok('a new request after the day has passed works', st === 200 && j.status === 'pending', `${st} ${JSON.stringify(j)}`);
kv.set('active_session:9', { value: 'sid-cleo' });
const epochBefore = twofa(9).epoch;
later(5);
sent.length = 0;
const both = await Promise.all([decide(fresh, 'approve'), decide(fresh, 'approve')]);
await settle();
const off = twofa(9);
ok('of two approves at once exactly one works', both.filter(([x]) => x === 200).length === 1 && both.filter(([x]) => x === 404).length === 1, both.map(([x]) => x).join());
ok('approving clears the client\'s 2FA, ends every remembered device and the live session', off.enabled === 0 && off.secret === null && off.recovery_json === '[]' && off.epoch > epochBefore && !kv.has('active_session:9'), JSON.stringify(off));
ok('  and the client gets a confirmation', sent.some(m => m.to === 'client@shop.test' && /reset/i.test(m.subject)), JSON.stringify(sent.map(m => m.subject)));
[lst, lj] = await call('GET', '/api/admin/clients', null, boss);
ok('  the client list shows the reset approved and 2FA off', (lj.clients || []).some(x => x.clientId === 'c_shop' && x.reset?.status === 'approved' && x.twoFactorOn === false), JSON.stringify((lj.clients || []).find(x => x.clientId === 'c_shop')));

// ── Deleting a client clears its owners' 2FA, name and photo ──
turnOn(9, C_SECRET);
kv.set('totp:attempts:9', { value: '{"count":1}' });
db.prepare("UPDATE users SET picture = 'https://api.test/api/avatar/00000000-0000-4000-8000-0000000000aa', name = 'Cleo', name_locked = 1, picture_locked = 1 WHERE id = 9").run();
files.set('avatars/00000000-0000-4000-8000-0000000000aa', 'img');
// A second owner whose email_client key exists but a lagging KV list does not show yet
db.exec(`INSERT INTO crm_settings (client_id) VALUES ('c_two');
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (11, 'new@two.test', 'email', 'new@two.test', 'Nia', ${Date.now()});`);
kv.set('email_client:new@two.test', { value: 'c_two' });
turnOn(11, C_SECRET);
const realList = KV.list;
KV.list = async (o) => { const r = await realList(o); return { ...r, keys: r.keys.filter(k => k.name !== 'email_client:new@two.test') }; };
// P2: a device remembered while 2FA was on must not read as remembered after the deletion
const p2Trust = crypto.randomUUID();
later(1); kv.set(`device:${p2Trust}`, { value: '9', metadata: { at: Date.now() } });
const cleared = (id, at) => { const r = db.prepare('SELECT * FROM user_2fa WHERE user_id = ?').get(id); return !!r && r.enabled === 0 && r.secret === null && r.recovery_json === '[]' && r.epoch >= at; };
later(1);
const delAt = Date.now();
let [dst, dj] = await call('DELETE', '/api/admin/clients/c_shop', { confirm: 'c_shop' }, boss);
const u9 = db.prepare('SELECT * FROM users WHERE id = 9').get();
ok('deleting a client clears its owner\'s 2FA, 2FA keys, photo, name and resets', dst === 200 && cleared(9, delAt) && !kv.has('totp:attempts:9') && !files.has('avatars/00000000-0000-4000-8000-0000000000aa') && u9.name === '' && u9.picture === '' && u9.name_locked === 0 && u9.picture_locked === 0 && !db.prepare("SELECT 1 FROM twofa_resets WHERE client_id = 'c_shop'").get(), `${dst} ${JSON.stringify(dj)} ${JSON.stringify(u9)}`);
ok('  and reports the counts', dj.deleted?.twoFactorCleared === 1 && dj.deleted?.photos === 1, JSON.stringify(dj.deleted));
{
    // The released address signed up again: a new client, the same user record
    db.prepare("INSERT INTO crm_settings (client_id) VALUES ('c_again')").run();
    const after = await session({ role: 'client', clientId: 'c_again', userId: 9 }, 'sid-p2');
    const [tst, tj] = await call('POST', '/api/account/device-status', { trustToken: p2Trust }, after);
    ok('P2: after the deletion a device remembered before it is not remembered', tst === 200 && tj.trustedForMe === false, `${tst} ${JSON.stringify(tj)}`);
}
[dst, dj] = await call('DELETE', '/api/admin/clients/c_two', { confirm: 'c_two' }, boss);
KV.list = realList;
ok('an owner a lagging list misses is still found through their user record', dst === 200 && cleared(11, delAt) && !kv.has('email_client:new@two.test'), `${dst} ${JSON.stringify(dj)}`);

// ── P3-P5: a reset request is one transaction, its daily cap is exact, and a link goes live only once its email
// was sent (a failed email leaves the earlier link working and does not use up one of the day's three) ──
db.exec(`INSERT INTO crm_settings (client_id) VALUES ('c_multi');
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (21, 'one@multi.test', 'email', 'one@multi.test', 'One', 0);
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (22, 'two@multi.test', 'email', 'two@multi.test', 'Two', 0);`);
kv.set('email_client:one@multi.test', { value: 'c_multi' });
kv.set('email_client:two@multi.test', { value: 'c_multi' });
turnOn(21, C_SECRET); turnOn(22, C_SECRET);
const multi = () => db.prepare("SELECT user_id, status, created_at FROM twofa_resets WHERE client_id = 'c_multi' ORDER BY created_at, user_id").all();
const freshBoss = async () => { db.prepare('UPDATE user_2fa SET inapp_fails = 0, inapp_paused_until = 0 WHERE user_id = 7').run(); boss = await session({ role: 'admin', clientId: 'agency_demo', userId: 7 }, `sid-boss-${Date.now()}`); };
const askMulti = async () => { later(1000); sent.length = 0; const r = await ask(await nextCode(ADMIN_SECRET), boss, 'c_multi'); await settle(); return r; };
await freshBoss();

let [mst, mj] = await askMulti();
ok('P3: two owners: both get a live link, both are emailed, and the reply says so', mst === 200 && mj.sent === 2 && mj.owners === 2 && multi().filter(r => r.status === 'pending').length === 2 && sent.length === 2, `${mst} ${JSON.stringify(mj)} ${JSON.stringify(multi())}`);

// A fault saving owner 2's link: nothing is saved, nothing is sent, and the links already out still work
const beforeFault = JSON.stringify(multi());
interpose = { match: /INSERT INTO twofa_resets/, fn: () => { interpose = { match: /INSERT INTO twofa_resets/, fn: () => { throw new Error('D1 fault'); } }; } };
[mst, mj] = await askMulti();
interpose = null;
ok('P3: a fault saving the second owner\'s link changes nothing and emails no one', mst === 500 && JSON.stringify(multi()) === beforeFault && sent.length === 0, `${mst} ${JSON.stringify(mj)} sent=${sent.length} ${JSON.stringify(multi())}`);

// Two requests today; a third request lands while this one is being saved: this one must not make a fourth
[mst, mj] = await askMulti();
ok('  (a second request today goes through)', mst === 200, `${mst} ${JSON.stringify(mj)}`);
const rowsBeforeRace = multi().length;
interpose = { match: /INSERT INTO twofa_resets/, fn: () => db.prepare("INSERT INTO twofa_resets (token_hash, client_id, user_id, admin_email, created_at, expires_at, status) VALUES ('another-request', 'c_multi', 21, 'ops@bytesfx.test', ?, ?, 'declined')").run(Date.now() - 5, Date.now() + 86400000) };
[mst, mj] = await askMulti();
interpose = null;
ok('P4: a request at the same moment as the day\'s third is refused, not made a fourth', mst === 429 && multi().length === rowsBeforeRace + 1 && sent.length === 0, `${mst} ${JSON.stringify(mj)} ${JSON.stringify(multi())}`);

// A new day. One request goes out; then the mail service fails
later(25 * 3600 * 1000);
await freshBoss();
[mst, mj] = await askMulti();
const liveLink = linkIn(sent.find(m => m.to === 'one@multi.test'));
sent.down = true;
[mst, mj] = await askMulti();
ok('P5: when no email can be sent the admin is told, and nothing is changed', mst === 502 && /could not be sent/i.test(mj.error || '') && multi().filter(r => r.status === 'unsent').length === 2, `${mst} ${JSON.stringify(mj)} ${JSON.stringify(multi().slice(-4))}`);
let [lkst] = await check(liveLink);
ok('P5:   and the link already out still works', lkst === 200, String(lkst));
[mst, mj] = await askMulti();
sent.down = false;
// Two unsent requests do not count: with one sent today, two more can go out, then the third is refused
const sentToday = [];
for (let i = 0; i < 3; i++) { [mst, mj] = await askMulti(); sentToday.push(mst); }
ok('P5: requests whose email failed do not use up the day\'s three', sentToday.join() === '200,200,429', sentToday.join());
{
    const live = multi().filter(r => r.status === 'pending'), last = Math.max(...live.map(r => r.created_at));
    ok('P4: the day\'s third request still reaches both owners (its own first row does not count against it)', live.filter(r => r.created_at === last).length === 2, JSON.stringify(live));
}

// ── P6: the client list shows the newest request, and not an approval the client has since undone ──
later(25 * 3600 * 1000);
await freshBoss();
[mst, mj] = await askMulti();
const link21 = linkIn(sent.find(m => m.to === 'one@multi.test')), link22 = linkIn(sent.find(m => m.to === 'two@multi.test'));
await decide(link21, 'approve');
const multiEntry = async () => { const [, lj] = await call('GET', '/api/admin/clients', null, boss); return (lj.clients || []).find(x => x.clientId === 'c_multi'); };
let e6 = await multiEntry();
ok('P6: one owner approved, one still waiting: the list shows the request waiting', e6?.reset?.status === 'pending', JSON.stringify(e6?.reset));
await decide(link22, 'approve');
e6 = await multiEntry();
ok('P6:   both approved: the list shows it approved and 2FA off', e6?.reset?.status === 'approved' && e6?.twoFactorOn === false, JSON.stringify(e6 && { reset: e6.reset, on: e6.twoFactorOn }));
turnOn(21, C_SECRET);
e6 = await multiEntry();
ok('P6: once the client turns 2FA on again, "Reset approved" is no longer shown', e6?.twoFactorOn === true && e6?.reset === undefined, JSON.stringify(e6 && { reset: e6.reset, on: e6.twoFactorOn }));

// ── Final review: a fault after the links were saved leaves no link stuck half-made ('sending') ──
later(25 * 3600 * 1000);
await freshBoss();
turnOn(22, C_SECRET); // P6 left owner 22 with 2FA off (their reset was approved): two owners again
const realKvGet = KV.get;
KV.get = async (k) => { if (String(k).startsWith('mail:')) throw new Error('KV fault'); return realKvGet(k); };
[mst, mj] = await askMulti();
KV.get = realKvGet;
ok('Final: mail settings that cannot be read: the admin is told, and no link is left half-made', mst === 502 && multi().every(r => r.status !== 'sending'), `${mst} ${JSON.stringify(mj)} ${JSON.stringify(multi().slice(-2))}`);
interpose = { match: /SET status = 'pending' WHERE token_hash/, fn: () => { throw new Error('D1 fault'); } };
[mst, mj] = await askMulti();
interpose = null;
ok('Final: a fault making one owner\'s link live leaves nothing half-made, and the other owner still gets theirs', mst === 200 && mj.sent === 1 && multi().every(r => r.status !== 'sending') && multi().filter(r => r.status === 'pending').length === 1, `${mst} ${JSON.stringify(mj)} ${JSON.stringify(multi().slice(-2))}`);

// ── Open minors 1: a link counts as sent only once its row went live. Only deleting the client removes a
// link's row, so a row that is gone while its email is out means the client no longer exists ──
db.exec(`INSERT INTO crm_settings (client_id) VALUES ('c_gone');
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (31, 'owner@gone.test', 'email', 'owner@gone.test', 'Gia', 0);`);
kv.set('email_client:owner@gone.test', { value: 'c_gone' });
turnOn(31, C_SECRET);
await freshBoss();
const gone = () => db.prepare("SELECT status FROM twofa_resets WHERE client_id = 'c_gone' ORDER BY created_at").all().map(r => r.status);
const askGone = async () => { later(1000); sent.length = 0; const r = await ask(await nextCode(ADMIN_SECRET), boss, 'c_gone'); await settle(); return r; };
let [gst, gj] = await askGone();
ok('  (a first request for this client goes out)', gst === 200 && gone().join() === 'pending', `${gst} ${JSON.stringify(gj)} ${gone()}`);
interpose = { match: /SET status = 'replaced'/, fn: () => db.prepare("DELETE FROM twofa_resets WHERE client_id = 'c_gone' AND status = 'sending'").run() };
[gst, gj] = await askGone();
interpose = null;
ok('Open 1: a new link whose row is gone does not replace the link already out', gone().join() === 'pending', gone().join());
ok('Open 1:   and the admin is not told "Sent"', gst === 404 && gj.success === undefined, `${gst} ${JSON.stringify(gj)}`);
interpose = { match: /SET status = 'pending' WHERE token_hash/, fn: () => db.prepare("DELETE FROM twofa_resets WHERE client_id = 'c_gone'").run() };
[gst, gj] = await askGone();
interpose = null;
ok('Open 1: a client deleted while its reset email is out: the email went, and the admin is told the client no longer exists', gst === 404 && gj.error === 'This client no longer exists.' && sent.length === 1 && gone().length === 0, `${gst} ${JSON.stringify(gj)} sent=${sent.length} ${gone()}`);

// ── Open minors 4: within the newest request a decline ("I didn't ask for this") is shown before an approval ──
db.exec(`INSERT INTO crm_settings (client_id) VALUES ('c_split'), ('c_solo');
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (41, 'a@split.test', 'email', 'a@split.test', 'Ada', 0);
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (42, 'b@split.test', 'email', 'b@split.test', 'Ben', 0);
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (43, 'one@solo.test', 'email', 'one@solo.test', 'Sol', 0);`);
kv.set('email_client:a@split.test', { value: 'c_split' });
kv.set('email_client:b@split.test', { value: 'c_split' });
kv.set('email_client:one@solo.test', { value: 'c_solo' });
turnOn(41, C_SECRET); turnOn(42, C_SECRET); turnOn(43, C_SECRET);
await freshBoss();
const askFor = async (cid) => { later(1000); sent.length = 0; const r = await ask(await nextCode(ADMIN_SECRET), boss, cid); await settle(); return r; };
const entryOf = async (cid) => { const [, list] = await call('GET', '/api/admin/clients', null, boss); return (list.clients || []).find(x => x.clientId === cid); };
await askFor('c_split');
const linkA = linkIn(sent.find(m => m.to === 'a@split.test')), linkB = linkIn(sent.find(m => m.to === 'b@split.test'));
await decide(linkA, 'approve');
later(5);
await decide(linkB, 'decline');
await settle();
let e4 = await entryOf('c_split');
ok('Open 4: one owner approved and the other declined: the list shows the decline', e4?.twoFactorOn === true && e4?.reset?.status === 'declined', JSON.stringify(e4 && { reset: e4.reset, on: e4.twoFactorOn }));
// A guard (it passes before the change too): an older decline never stands in for a newer approval
await askFor('c_solo');
await decide(linkIn(sent.find(m => m.to === 'one@solo.test')), 'decline');
await settle();
later(25 * 3600 * 1000);
await freshBoss();
await askFor('c_solo');
await decide(linkIn(sent.find(m => m.to === 'one@solo.test')), 'approve');
await settle();
e4 = await entryOf('c_solo');
ok('  (the newer approval shows while 2FA is off)', e4?.twoFactorOn === false && e4?.reset?.status === 'approved', JSON.stringify(e4 && { reset: e4.reset, on: e4.twoFactorOn }));
turnOn(43, C_SECRET);
e4 = await entryOf('c_solo');
ok('Open 4: declined, later approved, then 2FA on again: the older decline is not shown', e4?.twoFactorOn === true && e4?.reset === undefined, JSON.stringify(e4 && { reset: e4.reset, on: e4.twoFactorOn }));
// The order itself (a decline before an approval) decides only while 2FA is off for every owner: with it on,
// as in the first check above, the approval is left out before the order is asked
db.exec(`INSERT INTO crm_settings (client_id) VALUES ('c_rank');
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (44, 'a@rank.test', 'email', 'a@rank.test', 'Ann', 0);
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (45, 'b@rank.test', 'email', 'b@rank.test', 'Bo', 0);`);
kv.set('email_client:a@rank.test', { value: 'c_rank' });
kv.set('email_client:b@rank.test', { value: 'c_rank' });
turnOn(44, C_SECRET); turnOn(45, C_SECRET);
await askFor('c_rank');
await decide(linkIn(sent.find(m => m.to === 'a@rank.test')), 'approve');
later(5);
await decide(linkIn(sent.find(m => m.to === 'b@rank.test')), 'decline');
await settle();
db.exec('UPDATE user_2fa SET enabled = 0, secret = NULL WHERE user_id = 45'); // the owner who declined turns their own 2FA off
e4 = await entryOf('c_rank');
ok('Open 4: with 2FA off for every owner, the decline still shows before the approval', e4?.twoFactorOn === false && e4?.reset?.status === 'declined', JSON.stringify(e4 && { reset: e4.reset, on: e4.twoFactorOn }));

// ── Found on the live site on 2026-12-20: the admin typed their own code the way the app shows it ("123 456").
// It was refused as "not right" and counted as a wrong guess. It is the same code ──
db.exec(`INSERT INTO crm_settings (client_id) VALUES ('c_space');
INSERT INTO users (id, social_id, provider, email, name, created_at) VALUES (46, 'own@space.test', 'email', 'own@space.test', 'Spa', 0);`);
kv.set('email_client:own@space.test', { value: 'c_space' });
turnOn(46, C_SECRET);
await freshBoss();
later(1000); sent.length = 0;
const spacedCode = await nextCode(ADMIN_SECRET);
const [sst, sj] = await ask(`${spacedCode.slice(0, 3)} ${spacedCode.slice(3)}`, boss, 'c_space');
await settle();
ok('the admin\'s own code typed with a space ("123 456") sends the request, and is not counted as a wrong one',
    sst === 200 && sj.sent === 1 && sent.some(m => m.to === 'own@space.test') && twofa(7).inapp_fails === 0, `${sst} ${JSON.stringify(sj)} fails=${twofa(7).inapp_fails}`);
