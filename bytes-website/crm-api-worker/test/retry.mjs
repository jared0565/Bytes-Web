// A campaign email that cannot be sent must not be retried every minute for ever.
//
// The sending job takes the 50 oldest approved emails each minute. An email whose send failed stayed
// "approved" with the same send time, so it was tried again the next minute, without end, and each try
// wrote another "not sent" line into the lead's thread. Fifty such emails filled every run, and no other
// client's emails went out at all.
//
// Now each failure pushes the next try back (15 minutes, 1 hour, 4 hours, 18 hours), and after the
// fifth failure the email is marked "failed" and left alone.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const db = new DatabaseSync(':memory:'); const now = Date.now(), MIN = 60e3, HOUR = 3600e3;
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
INSERT INTO crm_settings VALUES ('acme','ai',0,'pro',0,0), ('broke','ai',0,'pro',0,0);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);`);
let blockAlter = false;
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null,
  run: async () => { if (blockAlter && /ALTER TABLE email_sequences/i.test(sql)) throw new Error('D1 refused the ALTER'); const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
// acme's sender works; broke's is refused by the mail service every time
const kv = new Map([['client:acme', JSON.stringify({ companyName: 'Acme Dental' })], ['mail:acme', JSON.stringify({ provider: 'resend', fromEmail: 'hi@acme.com', fromName: 'Acme', apiKey: 're_x' })],
  ['client:broke', JSON.stringify({ companyName: 'Broke Ltd' })], ['mail:broke', JSON.stringify({ provider: 'resend', fromEmail: 'hi@broke.com', fromName: 'Broke', apiKey: 're_bad' })]]);
const sent = []; let acmeDown = false;
globalThis.fetch = async (u, o = {}) => { u = String(u);
  if (u.includes('api.resend.com')) { const m = JSON.parse(o.body);
    if (String(m.from).includes('broke') || acmeDown) return new Response('{"message":"API key is invalid"}', { status: 401 });
    sent.push(m); return new Response('{"id":"x"}'); }
  return new Response('{}'); };
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const drip = mod.__internals.handleDripCron;
ok('the test can run the sending job', typeof drip === 'function');
const lead = db.prepare("INSERT INTO leads (id, client_id, name, email, is_verified, pipeline_stage, timestamp) VALUES (?, ?, 'Lead', ?, 1, 'active', ?)");
const seq = db.prepare("INSERT INTO email_sequences (id, lead_id, client_id, email_number, subject, body, status, scheduled_for) VALUES (?, ?, ?, 1, 'Subject', 'Body', 'approved', ?)");
const row = (id) => { try { return db.prepare('SELECT status s, scheduled_for t, attempts a FROM email_sequences WHERE id = ?').get(id); } catch (_) { const r = db.prepare('SELECT status s, scheduled_for t FROM email_sequences WHERE id = ?').get(id); return { ...r, a: undefined }; } };
const notSent = (leadId) => { try { return db.prepare("SELECT COUNT(*) n FROM lead_messages WHERE lead_id = ? AND status = 'failed'").get(leadId).n; } catch (_) { return 0; } };
const dueNow = (id) => db.prepare('UPDATE email_sequences SET scheduled_for = ? WHERE id = ?').run(Date.now() - 1000, id);

// ── If the database refuses the new column, emails still go out ──────────────
lead.run(900, 'acme', 'first@shop.com', now); seq.run(900, 900, 'acme', now - 1000);
blockAlter = true;
if (drip) await drip(env);
ok('an email still goes out when the new column cannot be added', sent.length === 1 && row(900).s === 'sent', `${sent.length} sent, ${JSON.stringify(row(900))}`);
blockAlter = false;

// ── One email that cannot be sent ────────────────────────────────────────────
lead.run(1, 'broke', 'priya@clinic.com', now); seq.run(1, 1, 'broke', now - 1000);
if (drip) await drip(env);
let r = row(1);
ok('a failed send is tried once and stays approved', notSent(1) === 1 && r.s === 'approved', `${notSent(1)} not-sent lines, ${JSON.stringify(r)}`);
ok('its next try is about 15 minutes away', Math.abs(r.t - (Date.now() + 15 * MIN)) < 5000 && r.a === 1, JSON.stringify({ inMin: Math.round((r.t - Date.now()) / MIN), a: r.a }));
if (drip) await drip(env);
ok('the next run, a minute later, does not try it again', notSent(1) === 1, `${notSent(1)} not-sent lines`);

// ── The gaps grow, and the fifth failure is the last ─────────────────────────
const gaps = [];
for (let i = 2; i <= 5; i++) { dueNow(1); if (drip) await drip(env); r = row(1); gaps.push(Math.round((r.t - Date.now()) / MIN)); }
ok('the second, third and fourth failures wait 1 hour, 4 hours and 18 hours', gaps[0] === 60 && gaps[1] === 240 && gaps[2] === 1080, JSON.stringify(gaps));
ok('the fifth failure marks the email failed', r.s === 'failed' && r.a === 5 && notSent(1) === 5, `${JSON.stringify(r)} after ${notSent(1)} not-sent lines`);
dueNow(1); if (drip) await drip(env);
ok('a failed email is never tried again', notSent(1) === 5, `${notSent(1)} not-sent lines`);

// ── Stuck emails do not hold up everyone else ────────────────────────────────
// 55 emails that cannot be sent, all due before one that can
for (let i = 0; i < 55; i++) { lead.run(100 + i, 'broke', `l${i}@x.com`, now); seq.run(100 + i, 100 + i, 'broke', now - HOUR + i); }
lead.run(2, 'acme', 'sam@shop.com', now); seq.run(2, 2, 'acme', now - 1000);
const before = sent.length;
if (drip) await drip(env);
if (drip) await drip(env);
ok('an email that can be sent goes out by the second run', sent.length === before + 1 && row(2).s === 'sent', `${sent.length - before} sent, ${JSON.stringify(row(2))}`);
ok('each stuck email was tried once in those two runs', db.prepare("SELECT COUNT(*) n FROM email_sequences WHERE id >= 100 AND id < 155 AND attempts = 1").get().n === 55, String(db.prepare("SELECT COUNT(*) n FROM lead_messages WHERE status = 'failed' AND lead_id >= 100").get().n));

// ── A send that works after an earlier failure ───────────────────────────────
lead.run(3, 'acme', 'kim@cafe.com', now); seq.run(3, 3, 'acme', now - 1000);
acmeDown = true; if (drip) await drip(env);
r = row(3);
ok('a client whose mail service is down for a moment keeps its email', r.s === 'approved' && r.a === 1, JSON.stringify(r));
acmeDown = false; dueNow(3); if (drip) await drip(env);
ok('and the email goes out on the next try', row(3).s === 'sent', JSON.stringify(row(3)));
