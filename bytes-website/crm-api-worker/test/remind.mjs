// The "please confirm your email" reminders: one lead's failed email must not touch anyone else's.
//
// The job runs every minute. It used to send to every lead in one loop and record all the sends at the
// end. When one send threw (a mail key with a character no web request can carry), the loop stopped
// before that record was written: the leads already emailed were emailed again a minute later, every
// minute, and the leads after it got nothing.
//
// Now each reminder is claimed in the database just before it is sent, each lead's failure is its own,
// and one the mail service refuses waits 15 minutes, 1, 4 and 18 hours before it is given up.
import { DatabaseSync } from 'node:sqlite';
// The job looks at the hour of the day, so the clock is fixed: 10:00 on a summer morning
const RealDate = Date, MIN = 60e3, HOUR = 3600e3;
let clock = new RealDate(2026, 5, 10, 10, 0).getTime();
globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } };
const mod = await import('./src/index.js');

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, is_verified INTEGER, verification_token TEXT, timestamp INTEGER, v_email_2_sent INTEGER DEFAULT 0, v_email_3_sent INTEGER DEFAULT 0);`);
let blockAlter = false, writes = 0, refuseWrites = false;
const prep = (sql) => { let a = []; const write = /^\s*UPDATE leads/i.test(sql);
  const gate = () => { if (blockAlter && /ALTER TABLE leads/i.test(sql)) throw new Error('D1 refused the ALTER'); if (write) { writes++; if (refuseWrites) throw new Error('D1 is down'); } };
  const o = { bind: (...x) => { a = x; return o; }, all: async () => { gate(); return { results: db.prepare(sql).all(...a) }; }, first: async () => { gate(); return db.prepare(sql).get(...a) ?? null; },
    run: async () => { gate(); const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes) } }; } }; return o; };
const mail = (x) => JSON.stringify({ provider: 'resend', fromEmail: 'hi@shop.com', fromName: 'Shop', apiKey: 're_x', ...x });
const kv = new Map([['mail:good', mail({ apiKey: 're_good' })], ['mail:badkey', mail({ provider: 'mailgun', mailgunDomain: 'mg.shop.com', apiKey: 'key-\u0416' })],
  ['mail:drops', mail({ apiKey: 're_drops' })], ['mail:refused', mail({ apiKey: 're_refused' })], ['mail:garbled', '{not json']]);
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV };
const sent = []; let tries = 0, refusing = true;
globalThis.fetch = async (u, o = {}) => { const auth = o.headers?.Authorization || '', to = o.body ? JSON.parse(o.body).to?.[0] : ''; tries++;
  if (auth.includes('re_drops')) { sent.push(to); throw new TypeError('fetch failed'); } // the connection drops after the email was handed over
  if (auth.includes('re_refused') && refusing) return new Response('{"message":"API key is invalid"}', { status: 401 });
  sent.push(to); return new Response('{"id":"x"}'); };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const run = async (n = 1) => { for (let i = 0; i < n; i++) { await mod.__internals.handleVerificationCron(env); clock += MIN; } };
const add = (id, client, day = 1) => db.prepare("INSERT INTO leads (id, client_id, name, email, is_verified, verification_token, timestamp) VALUES (?, ?, 'Lead', ?, 0, ?, ?)").run(id, client, `l${id}@x.com`, `tok-${id}`, clock - day * 24 * HOUR);
const times = (id) => sent.filter(t => t === `l${id}@x.com`).length;
const lead = (id) => db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
const fresh = () => { db.exec('DELETE FROM leads'); sent.length = 0; tries = 0; writes = 0; };

// ── If the database refuses the new columns, reminders still go out, once ────
blockAlter = true; add(900, 'good'); await run(2);
ok('a reminder still goes out, once, when the new columns cannot be added', times(900) === 1 && lead(900).v_email_2_sent === 1, `${times(900)} sent`);
blockAlter = false; fresh();

// ── One client's bad key ─────────────────────────────────────────────────────
add(1, 'good'); add(2, 'badkey'); add(3, 'good');
await run(5);
ok('a lead before the one that fails is reminded once in five runs', times(1) === 1, `${times(1)} emails`);
ok('a lead after the one that fails is reminded too', times(3) === 1, `${times(3)} emails`);
ok('both are recorded as sent', lead(1).v_email_2_sent === 1 && lead(3).v_email_2_sent === 1);
ok('the lead of the client whose key cannot be sent is left for when it is mended', lead(2).v_email_2_sent === 0 && times(2) === 0);
kv.set('mail:badkey', mail({ apiKey: 're_mended' })); await run();
ok('and is reminded once it is', times(2) === 1, `${times(2)} emails`);
fresh();

// ── Settings that cannot be read ─────────────────────────────────────────────
add(4, 'garbled'); add(5, 'good'); await run(2);
ok('mail settings that cannot be read stop only their own client', times(5) === 1 && times(4) === 0, `${times(5)} emails`);
fresh();

// ── A connection that drops may have delivered the email ─────────────────────
add(6, 'drops'); add(7, 'good'); await run(5);
ok('a reminder whose connection dropped is not sent again', times(6) === 1, `${times(6)} emails`);
ok('and the next lead still gets theirs', times(7) === 1, `${times(7)} emails`);
fresh();

// ── No sender yet: nothing is sent, and nothing is written every minute ──────
add(8, 'nosender'); await run(3);
ok('a client with no email sender costs no database writes', writes === 0 && tries === 0, `${writes} writes, ${tries} requests`);
kv.set('mail:nosender', mail()); await run();
ok('its lead is reminded once a sender is connected', times(8) === 1, `${times(8)} emails`);
fresh();

// ── A mail service that says no ──────────────────────────────────────────────
add(9, 'refused'); await run(5);
ok('a refused reminder is not tried again a minute later', tries === 1, `${tries} tries in 5 minutes`);
const after = async (ms) => { clock += ms; const before = tries; await run(); return tries - before; };
ok('it is tried again after 15 minutes, not before', await after(5 * MIN) === 0 && await after(8 * MIN) === 1, `${tries} tries`);
ok('then after an hour', await after(50 * MIN) === 0 && await after(12 * MIN) === 1, `${tries} tries`);
refusing = false;
ok('and goes out if the service has recovered', await after(4 * HOUR + MIN) === 1 && times(9) === 1 && lead(9).v_email_2_sent === 1, `${times(9)} emails`);
refusing = true; fresh();
clock = new RealDate(2026, 5, 11, 10, 0).getTime(); add(10, 'refused');
for (let i = 0; i < 24 * 5; i++) { clock += HOUR - MIN; await run(); }
ok('after five refusals each reminder is given up', tries === 10 && lead(10).v_email_2_sent === 1 && lead(10).v_email_3_sent === 1, `${tries} tries in 5 days, for two reminders`);
fresh();

// ── A reminder that went out after some refusals leaves the next one all its tries ──
clock = new RealDate(2026, 5, 11, 10, 0).getTime(); add(14, 'refused'); await run(); await after(16 * MIN);
refusing = false; await after(HOUR + MIN); refusing = true;
ok('a reminder that went out starts the count again', times(14) === 1 && !lead(14).v_email_tries && !lead(14).v_email_next, JSON.stringify([lead(14).v_email_tries, lead(14).v_email_next]));
fresh();

// ── A key saved with a space at its end worked before, and still does ────────
kv.set('mail:spaced', mail({ apiKey: 're_good ' })); add(15, 'spaced'); await run();
ok('a stored key with a space at its end still sends', times(15) === 1, `${times(15)} emails`);
fresh();

// ── Two runs at the same moment, and a database that cannot record ───────────
clock = new RealDate(2026, 5, 20, 10, 0).getTime(); add(11, 'good');
await Promise.all([mod.__internals.handleVerificationCron(env), mod.__internals.handleVerificationCron(env)]);
ok('two runs at the same moment send one email', times(11) === 1, `${times(11)} emails`);
fresh(); add(12, 'good'); refuseWrites = true; await run(3);
ok('nothing is sent while the database cannot record it', times(12) === 0, `${times(12)} emails`);
refuseWrites = false; await run();
ok('and the reminder goes out once it can', times(12) === 1, `${times(12)} emails`);
fresh();

// ── Old leads are left alone ─────────────────────────────────────────────────
// A client who connects an email sender months later must not have every old lead emailed at once
clock = new RealDate(2026, 5, 24, 19, 0).getTime();
kv.delete('mail:late'); add(20, 'late', 200); add(21, 'late', 8); add(22, 'late', 6); await run();
kv.set('mail:late', mail()); await run(3);
ok('a lead older than seven days is not reminded', times(20) === 0 && times(21) === 0, `${times(20)} and ${times(21)} emails`);
ok('and nothing is written for it', lead(21).v_email_2_sent === 0 && lead(21).v_email_3_sent === 0);
ok('a newer one still gets both reminders', times(22) === 2, `${times(22)} emails`);
fresh();

// ── Someone who confirms is left alone ───────────────────────────────────────
add(13, 'good'); db.exec('UPDATE leads SET is_verified = 1, verification_token = NULL WHERE id = 13'); await run();
ok('a lead who has confirmed is not reminded', times(13) === 0);

// ── Keys are checked when they are saved ─────────────────────────────────────
const token = await mod.signJWT({ role: 'admin', clientId: 'agency_demo' }, 'x');
const save = async (body) => { const r = await mod.__app.fetch(new Request('http://x/api/mail-settings', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), env, { waitUntil() {} }); return { status: r.status, ...(await r.json()) }; };
const stored = () => JSON.parse(kv.get('mail:agency_demo') || '{}');
let r = await save({ provider: 'resend', fromEmail: 'hi@shop.com', apiKey: '  re_live\n' });
ok('spaces and line breaks around a pasted key are dropped', r.status === 200 && stored().apiKey === 're_live', JSON.stringify([r.status, r.error, stored().apiKey]));
for (const [what, key] of [['a non-Latin letter', 're_\u0416'], ['a curly quote', 're_abc\u201d'], ['a space inside', 're_a bc']]) {
  r = await save({ apiKey: key });
  ok(`a key with ${what} is refused with a reason`, r.status === 400 && /API key/.test(r.error) && stored().apiKey === 're_live', JSON.stringify([r.status, r.error]));
}
r = await save({ fromName: 'Shop Ltd', apiKey: '\u2022\u2022\u2022\u2022live' });
ok('the masked key the page shows still keeps the saved one', r.status === 200 && stored().apiKey === 're_live' && stored().fromName === 'Shop Ltd', JSON.stringify([r.status, r.error]));
