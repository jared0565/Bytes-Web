// What AI costs, for Manage Clients: read by admins only, by month, and kept without a name once a client is deleted.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
console.error = () => {}; // a failure is caused on purpose
const realNow = Date.now; let clock = Date.parse('2026-12-25T10:00:00Z'); Date.now = () => clock;
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
INSERT INTO crm_settings VALUES ('acme','ai',1,'pro',0,0);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, session_id TEXT);
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT);
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);`);
let broken = false;
const prep = (sql) => { const go = (f) => { if (broken && /ai_usage/.test(sql)) throw new Error('D1 is down'); return f(db.prepare(sql)); }; let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: go(s => s.all(...a)) }), first: async () => go(s => s.get(...a)) ?? null, run: async () => { const r = go(s => s.run(...a)); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kv = new Map([['client:acme', '{"companyName":"Acme"}'], ['client:other', '{}']]);
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k), list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
// All or nothing, as D1's batch is
const batch = async (list) => { db.exec('BEGIN'); try { const out = []; for (const s of list) out.push(await s.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } };
const env = { DB: { prepare: prep, batch }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV, FILES: { delete: async () => {} } };
const admin = await mod.signJWT({ role: 'admin' }, 'x'), client = await mod.signJWT({ role: 'client', clientId: 'acme' }, 'x');
const call = async (path, token = admin, method = 'GET', body) => { const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), env, { waitUntil: () => {} }); return [r.status, await r.json().catch(() => ({}))]; };
const costs = (q = '', t) => call('/api/admin/ai-costs' + q, t);

let [st, d] = await costs();
ok('before anything has been counted: an empty month, not an error', st === 200 && d.month === '2026-12' && d.rows?.length === 0 && d.since === null, JSON.stringify([st, d]));

db.exec(`CREATE TABLE ai_usage (day TEXT NOT NULL, client_id TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL, calls INTEGER NOT NULL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL, cost REAL NOT NULL, unpriced INTEGER NOT NULL, PRIMARY KEY (day, client_id, kind, model));
INSERT INTO ai_usage VALUES ('2026-11-30','acme','chat','m1',9,1,1,9.0,0),('2026-12-01','acme','chat','m1',2,10,5,0.25,0),('2026-12-25','acme','chat','m1',3,20,5,0.5,1),('2026-12-25','acme','email','m2',1,20,5,0.125,0),
 ('2026-12-25','default','chat','m1',4,1,1,1.0,0),('2026-12-25','','email','m2',1,1,1,2.0,0),('2026-12-31','other','lead','m1',1,1,1,4.0,0),('2027-01-01','acme','chat','m1',1,1,1,8.0,0),('2026-12-25','(deleted)','chat','m1',1,2,3,16.0,0);`);
[st, d] = await costs(); const row = (id, kind) => d.rows.find(r => r.clientId === id && r.kind === kind) || {};
ok("the month's days are added up for each client, purpose and model", row('acme', 'chat').cost === 0.75 && row('acme', 'chat').calls === 5 && row('acme', 'chat').unpriced === 1 && row('acme', 'chat').tokensIn === 30 && row('acme', 'email').cost === 0.125 && row('acme', 'email').model === 'm2', JSON.stringify(d));
ok('only that month is in it, from its first day to its last', d.rows.reduce((s, r) => s + r.cost, 0) === 23.875, JSON.stringify(d.rows));
ok('the page is told when counting began and which months there are', d.since === '2026-11-30' && d.months.join() === '2027-01,2026-12,2026-11', JSON.stringify([d.since, d.months]));
[st, d] = await costs('?month=2026-11');
ok('an earlier month can be asked for', st === 200 && d.month === '2026-11' && d.rows.length === 1 && d.rows[0].cost === 9, JSON.stringify(d));
const bad = []; for (const m of ['2026-13', '2026-1', "2026-12' OR 1=1", '%25', '2026-12-01']) bad.push((await costs('?month=' + encodeURIComponent(m)))[0]);
ok('anything that is not a month is refused', bad.every(s => s === 400), bad.join());
const [c1, cd] = await costs('', client), [c2] = await costs('', null);
ok('a client, or nobody signed in, sees no costs', c1 === 403 && !cd.rows && c2 === 401, `${c1} ${c2}`);
broken = true; [st, d] = await costs(); broken = false;
ok('a failed read is an error, never a zero', st === 500 && !!d.error && !d.rows, JSON.stringify([st, d]));

// ─── Whose cost it is ─────────────────────────────────────────────────────────
const asked = []; env.LLM = { complete: async (a) => { asked.push(a); return { text: '{"next_best_action":"Call","emails":[{"email_number":1,"subject":"Hi","body":"Hello"}]}' }; } };
db.exec("INSERT INTO leads (id, client_id, name, email, service, is_verified, timestamp) VALUES (7, 'acme', 'Ann', 'ann@buyer.com', 'SEO', 1, 1)");
const [gs, gd] = await call('/api/generate-sequence', client, 'POST', { leadId: 7 });
ok('the follow-up emails AI writes are counted for the client whose lead it is', gs === 200 && asked.length === 1 && asked[0].clientId === 'acme', JSON.stringify([gs, gd, asked.map(a => a.clientId)]).slice(0, 300));

// ─── Deleting a client ────────────────────────────────────────────────────────
const sum = () => db.prepare('SELECT SUM(cost) AS c, SUM(calls) AS n, SUM(tokens_in) AS t, SUM(unpriced) AS u FROM ai_usage').get(); const before = sum();
[st] = await call('/api/admin/clients/acme', admin, 'DELETE', { confirm: 'acme' });
ok("deleting a client takes its ID off its costs and leaves every total as it was", st === 200 && !db.prepare("SELECT 1 FROM ai_usage WHERE client_id = 'acme'").get() && JSON.stringify(sum()) === JSON.stringify(before), JSON.stringify([st, before, sum()]));
const gone = db.prepare("SELECT * FROM ai_usage WHERE client_id = '(deleted)' AND day = '2026-12-25' AND kind = 'chat'").get(); ok('its costs join those of clients deleted before', gone?.cost === 16.5 && gone.calls === 4 && gone.tokens_in === 22 && gone.unpriced === 1, JSON.stringify(gone));
ok("another client's costs are untouched", db.prepare("SELECT cost FROM ai_usage WHERE client_id = 'other'").get().cost === 4);
