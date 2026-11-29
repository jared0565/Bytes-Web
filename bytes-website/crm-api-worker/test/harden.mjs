// Three gaps a second real client would open:
//  1. /api/templates returned every client's email templates to any signed-in client.
//  2. Deleting a client left its owner's session alive, so the owner could go on writing
//     settings for a client that no longer exists.
//  3. A website rule on a shared ending ("*.co.uk", "*.github.io") was accepted, which allows the
//     chatbot on every site under that ending. The admin and Bytes-website save paths had no
//     wildcard check at all.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
INSERT INTO crm_settings VALUES ('acme','ai',1,'business',0,0), ('other','ai',1,'business',0,0);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT);
CREATE TABLE users (id INTEGER PRIMARY KEY, social_id TEXT, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
INSERT INTO users (id, email) VALUES (7,'o@acme.com'), (8,'x@other.com');
CREATE TABLE email_templates (id INTEGER PRIMARY KEY, client_id TEXT NOT NULL, name TEXT NOT NULL, steps_json TEXT NOT NULL);
INSERT INTO email_templates (client_id, name, steps_json) VALUES ('agency_demo','Standard','[]'), ('default','House','[]'), ('acme','Acme own','[]'), ('other','Other own','[]');`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kv = new Map([['client:acme', '{}'], ['client:other', '{}'], ['email_client:o@acme.com', 'acme'], ['email_client:x@other.com', 'other'],
  ['active_session:7', 'sid-acme'], ['active_session:8', 'sid-other']]);
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k), list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV, FILES: { delete: async () => {} } };
const ctx = { waitUntil: () => {} };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const call = (method, path, token, body) => mod.__app.fetch(new Request('http://x' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, ctx);

const admin = await mod.signJWT({ role: 'admin' }, 'x');
// Signed in the way a real owner is: a user id and the session the server holds for it
const acme = await mod.signJWT({ role: 'client', clientId: 'acme', userId: 7, sessionId: 'sid-acme' }, 'x');
const other = await mod.signJWT({ role: 'client', clientId: 'other', userId: 8, sessionId: 'sid-other' }, 'x');

// ── 1. Templates ────────────────────────────────────────────────────────────
const names = async (token) => { const r = await call('GET', '/api/templates', token); return [r.status, ((await r.json().catch(() => [])) || []).map(t => t.name).sort()]; };
let [st, list] = await names(acme);
ok('a client gets its own templates and the standard ones', st === 200 && list.join() === 'Acme own,House,Standard', `${st} ${list}`);
ok('a client never gets another client\'s templates', !list.includes('Other own'), String(list));
[st, list] = await names(admin);
ok('an admin gets every template', st === 200 && list.length === 4, `${st} ${list}`);
[st, list] = await names(await mod.signJWT({ role: 'client' }, 'x'));
ok('a session with no client gets only the standard ones', st === 200 && list.join() === 'House,Standard', `${st} ${list}`);

// ── 3. Website rules (before the delete below removes acme) ──────────────────
const tried = ['*.co.uk', '*.example.co.uk', 'shop.com', '*.github.io', '*.com', '*.mysite.github.io', 'co.uk'];
const kept = ['*.example.co.uk', 'shop.com', '*.mysite.github.io', 'co.uk'];
let r = await call('POST', '/api/installations', acme, { allowedDomains: tried });
let j = await r.json().catch(() => ({}));
ok('a client cannot save a wildcard on a shared ending', r.status === 200 && JSON.stringify(j.allowedDomains) === JSON.stringify(kept), `${r.status} ${JSON.stringify(j)}`);
ok('what the client saved is what is stored', JSON.stringify(JSON.parse(kv.get('client:acme')).allowedDomains) === JSON.stringify(kept), kv.get('client:acme'));

r = await call('POST', '/api/config', admin, { clientId: 'other', settings: { allowedDomains: tried } });
ok('an admin cannot save one for a client either', r.status === 200 && JSON.stringify(JSON.parse(kv.get('client:other')).allowedDomains) === JSON.stringify(kept), `${r.status} ${kv.get('client:other')}`);

r = await call('POST', '/api/site-settings', admin, { allowedDomains: tried });
const house = JSON.parse(kv.get('client:default') || '{}');
ok('nor for the Bytes website', r.status === 200 && JSON.stringify(house.allowedDomains) === JSON.stringify(kept), `${r.status} ${JSON.stringify(house.allowedDomains)}`);

// ── 2. Deleting a client ends its owners' sessions ───────────────────────────
r = await call('GET', '/api/templates', acme);
ok('before the delete the owner is signed in', r.status === 200, String(r.status));
r = await call('DELETE', '/api/admin/clients/acme', admin, { confirm: 'acme' });
j = await r.json().catch(() => ({}));
ok('the client is deleted', r.status === 200 && !kv.has('client:acme') && !kv.has('email_client:o@acme.com'), `${r.status} ${JSON.stringify(j)}`);
ok('its owner\'s session is ended', !kv.has('active_session:7'), [...kv.keys()].join());
ok('the delete reports the sessions it ended', j.deleted?.sessions === 1, JSON.stringify(j.deleted));
r = await call('GET', '/api/templates', acme);
ok('the owner\'s token no longer works', r.status === 401, String(r.status));
r = await call('POST', '/api/installations', acme, { allowedDomains: ['shop.com'] });
ok('so it cannot write settings for the deleted client', r.status === 401 && !kv.has('client:acme'), `${r.status} ${kv.has('client:acme')}`);
r = await call('GET', '/api/templates', other);
ok('another client\'s owner stays signed in', r.status === 200 && kv.get('active_session:8') === 'sid-other', String(r.status));
