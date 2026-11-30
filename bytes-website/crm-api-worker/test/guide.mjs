// The setup guide a new client sees in the dashboard is shown until they say "Got it", and that is
// remembered on the server, per client: it follows them to another device, and one client's answer
// never hides another client's guide. An admin has no guide.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT DEFAULT 'free', trial_started_at INTEGER DEFAULT 0, trial_ends_at INTEGER DEFAULT 0);
INSERT INTO crm_settings (client_id) VALUES ('anna-1234'), ('ben-1234');
CREATE TABLE users (id INTEGER PRIMARY KEY, social_id TEXT, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT);`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; },
  all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null,
  run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kvs = () => { const mp = new Map(); return { mp, get: async k => mp.get(k) ?? null, put: async (k, v) => { mp.set(k, v); }, delete: async k => mp.delete(k),
  list: async ({ prefix = '' } = {}) => ({ keys: [...mp.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) }; };
const OT = kvs(), CS = kvs();
CS.mp.set('client:anna-1234', '{}'); CS.mp.set('client:ben-1234', '{}');
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: OT, CLIENT_SETTINGS: CS, FILES: { delete: async () => {} } };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const call = async (method, path, tok, body) => { const h = { 'Content-Type': 'application/json' }; if (tok) h.Authorization = 'Bearer ' + tok;
  const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body) }), env, { waitUntil() {} }); return [r.status, await r.json().catch(() => ({}))]; };
const anna = await mod.signJWT({ role: 'client', clientId: 'anna-1234' }, 'x'), annaElsewhere = await mod.signJWT({ role: 'client', clientId: 'anna-1234' }, 'x');
const ben = await mod.signJWT({ role: 'client', clientId: 'ben-1234' }, 'x'), admin = await mod.signJWT({ role: 'admin', clientId: 'agency_demo' }, 'x');

let [st, j] = await call('GET', '/api/setup-guide');
ok('someone who is not signed in is refused', st === 401, `${st}`);
[st, j] = await call('POST', '/api/setup-guide/seen');
ok('and cannot mark anything', st === 401 && [...OT.mp.keys()].filter(k => k.startsWith('guide_seen:')).length === 0, `${st}`);
[st, j] = await call('GET', '/api/setup-guide', anna);
ok('a new client is shown the guide, with their own client ID for the install code', st === 200 && j.show === true && j.clientId === 'anna-1234', `${st} ${JSON.stringify(j)}`);
[st, j] = await call('GET', '/api/setup-guide', anna);
ok('looking does not hide it: it shows again on the next visit', st === 200 && j.show === true, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('POST', '/api/setup-guide/seen', anna);
ok('"Got it" is accepted', st === 200 && j.success === true, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('GET', '/api/setup-guide', anna);
ok('and the guide is not shown again', st === 200 && j.show === false && j.clientId === 'anna-1234', `${st} ${JSON.stringify(j)}`);
[st, j] = await call('GET', '/api/setup-guide', annaElsewhere);
ok('on another device either', st === 200 && j.show === false, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('GET', '/api/setup-guide', ben);
ok('another client still sees theirs', st === 200 && j.show === true && j.clientId === 'ben-1234', `${st} ${JSON.stringify(j)}`);
[st, j] = await call('GET', '/api/setup-guide', admin);
ok('an admin has no guide', st === 200 && j.show === false && !j.clientId, `${st} ${JSON.stringify(j)}`);
[st, j] = await call('POST', '/api/setup-guide/seen', admin);
ok('and cannot mark one for the agency account', st === 403 && !OT.mp.has('guide_seen:agency_demo'), `${st} ${JSON.stringify(j)}`);
// A deleted client leaves nothing behind
await call('GET', '/api/leads', admin); // creates the sales tables a deletion clears
[st, j] = await call('DELETE', '/api/admin/clients/anna-1234', admin, { confirm: 'anna-1234' });
ok('deleting a client removes its "Got it"', st === 200 && !OT.mp.has('guide_seen:anna-1234'), `${st} ${[...OT.mp.keys()].join()}`);
