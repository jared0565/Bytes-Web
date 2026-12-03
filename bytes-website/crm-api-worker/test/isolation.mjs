// Tenant isolation: one client's session can neither read nor change anything of another client's.
// Client A is "acme", client B is "beta". Every check below uses B's session against A's data, by
// asking for A's id outright, by passing A's client id where a route takes one, and by guessing the
// numeric ids of A's leads, sequences and files. Admin-only routes must refuse a client outright.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const now = Date.now();
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT DEFAULT 'ai', auto_approve_campaigns INTEGER DEFAULT 0, plan TEXT DEFAULT 'free', trial_started_at INTEGER DEFAULT 0, trial_ends_at INTEGER DEFAULT 0, signup_source TEXT, signup_campaign TEXT);
INSERT INTO crm_settings (client_id, plan) VALUES ('acme', 'business'), ('beta', 'business');
CREATE TABLE users (id INTEGER PRIMARY KEY, social_id TEXT, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
INSERT INTO users (id, email, name) VALUES (1, 'owner@acme.test', 'Ann Acme'), (2, 'owner@beta.test', 'Bea Beta');
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER DEFAULT 1, verification_token TEXT, pipeline_stage TEXT DEFAULT 'lead', next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
INSERT INTO leads (id, client_id, name, email, service, budget, summary, timestamp) VALUES
  (1, 'acme', 'Acme Secret Lead', 'secret@acme-lead.test', 'Website', '£9,000', 'acme private summary', ${now - 3600e3}),
  (2, 'beta', 'Beta Lead', 'lead@beta-lead.test', 'Logo', '£500', 'beta summary', ${now - 3600e3});
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT, visitor TEXT);
INSERT INTO chat_logs (client_id, user_message, bot_response, timestamp, session_id) VALUES
  ('acme', 'acme private question', 'acme private answer', ${now - 3600e3}, 's-a'),
  ('beta', 'beta question', 'beta answer', ${now - 3600e3}, 's-b');
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
INSERT INTO email_sequences (id, lead_id, client_id, email_number, subject, body, status, scheduled_for) VALUES (1, 1, 'acme', 1, 'acme subject', 'acme body', 'draft', ${now + 86400e3});
CREATE TABLE email_templates (id INTEGER PRIMARY KEY, client_id TEXT NOT NULL, name TEXT NOT NULL, steps_json TEXT NOT NULL);
INSERT INTO email_templates (client_id, name, steps_json) VALUES ('acme', 'Acme private template', '[]'), ('beta', 'Beta template', '[]');`);
// Like the real database, binding undefined is an error
const prep = (sql) => { let a = []; const o = { bind: (...x) => { if (x.some(v => v === undefined)) throw new Error('D1_TYPE_ERROR: undefined'); a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kv = new Map([
    ['client:acme', JSON.stringify({ companyName: 'Acme Co', mode: 'ai', systemPrompt: 'ACME PRIVATE PROMPT', allowedDomains: ['acme.test', 'shop.acme.test'], alertEmail: 'alerts@acme.test' })],
    ['client:beta', JSON.stringify({ companyName: 'Beta Co', mode: 'ai', systemPrompt: 'beta prompt', allowedDomains: ['beta.test'] })],
    ['mail:acme', JSON.stringify({ provider: 'resend', fromEmail: 'hi@acme.test', fromName: 'Acme', apiKey: 're_acme_secret_key' })],
    ['mail:beta', JSON.stringify({ provider: 'resend', fromEmail: 'hi@beta.test', fromName: 'Beta', apiKey: 're_beta_key' })],
    ['email_client:owner@acme.test', 'acme'], ['email_client:owner@beta.test', 'beta'],
    ['active_session:1', 'sa'], ['active_session:2', 'sb'],
    ['migr:bot-modes-v1', '1'],
]);
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k), list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
const r2 = new Map([['files/acme/1', new Uint8Array([1, 2, 3])]]);
const sent = [];
globalThis.fetch = async (u, o = {}) => { u = String(u); if (u.includes('api.resend.com')) { sent.push(JSON.parse(o.body)); return new Response('{"id":"x"}'); } throw new Error('no network'); };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', ADMIN_EMAILS: 'boss@bytesfx.test', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    FILES: { get: async k => r2.has(k) ? { body: new Response(r2.get(k)).body } : null, put: async () => {}, delete: async () => {} } };
const ctx = { waitUntil: () => {} };
const call = async (t, m, path, body) => { const h = { 'Content-Type': 'application/json' }; if (t) h.Authorization = 'Bearer ' + t; const r = await mod.__app.fetch(new Request('http://x' + path, { method: m, headers: h, body: body && JSON.stringify(body) }), env, ctx); return [r.status, await r.text()]; };
const A = await mod.signJWT({ role: 'client', clientId: 'acme', userId: 1, sessionId: 'sa' }, 'x');
const B = await mod.signJWT({ role: 'client', clientId: 'beta', userId: 2, sessionId: 'sb' }, 'x');
// Nothing of A's may appear in a reply to B: names, emails, prompt, chat text, sender, key, template
const A_MARKS = /acme|Acme Secret Lead|secret@acme-lead|ACME PRIVATE|re_acme/i;
const leak = (text) => (String(text).match(A_MARKS) || [])[0];

// The lead file tables exist after the first sales call; A's lead has one stored file
await call(A, 'GET', '/api/leads');
db.exec(`INSERT INTO lead_files (id, lead_id, client_id, name, type, size, r2_key, status, ts) VALUES (1, 1, 'acme', 'acme-brief.pdf', 'application/pdf', 777, 'files/acme/1', 'stored', ${now});
INSERT INTO lead_messages (lead_id, client_id, direction, kind, subject, body, status, ts) VALUES (1, 'acme', 'in', 'reply', 'acme thread', 'acme private reply', 'sent', ${now});`);
const leadA = () => JSON.stringify(db.prepare('SELECT * FROM leads WHERE id = 1').get());
const leadBefore = leadA();
const kvBefore = { cfg: kv.get('client:acme'), mail: kv.get('mail:acme') };

// ── The control: A does see its own data (a check that cannot fail would prove nothing) ──
let [st, t] = await call(A, 'GET', '/api/leads');
ok('control: A reads its own leads', st === 200 && /Acme Secret Lead/.test(t), `${st} ${t.slice(0, 80)}`);
[st, t] = await call(A, 'GET', '/api/leads/1/messages');
ok('control: A reads its own lead thread', st === 200 && /acme private reply/.test(t), `${st}`);

// ── Reads: B gets only its own ──────────────────────────────────────────────
const reads = [
    ['GET', '/api/leads'], ['GET', '/api/logs'], ['GET', '/api/conversations'], ['GET', '/api/conversations?clientId=acme'],
    ['GET', '/api/analytics'], ['GET', '/api/analytics?clientId=acme'], ['GET', '/api/chatbot/status?clientId=acme'],
    ['GET', '/api/installations'], ['GET', '/api/mail-settings'], ['GET', '/api/templates'], ['GET', '/api/sales/status'],
    ['GET', '/api/setup-guide'], ['GET', '/api/auth/me'], ['GET', '/api/config'], ['GET', '/api/crm-settings'],
];
for (const [m, p] of reads) {
    [st, t] = await call(B, m, p);
    ok(`B ${m} ${p}: answers with nothing of A's`, st < 500 && !leak(t), `${st} leaked "${leak(t)}"`);
}
[st, t] = await call(B, 'GET', '/api/leads');
ok('  and B still sees its own lead (the reads were not empty by accident)', /Beta Lead/.test(t), t.slice(0, 80));
[st, t] = await call(B, 'GET', '/api/chatbot/status?clientId=acme');
ok('  the chatbot status asked for A is B\'s own (one website, not A\'s two)', st === 200 && JSON.parse(t).domains === 1, t);
[st, t] = await call(B, 'GET', '/api/sales/status');
ok('  the file storage figure counts none of A\'s files', st === 200 && JSON.parse(t).files.bytes === 0, t);
for (const p of ['/api/config?clientId=acme', '/api/crm-settings?clientId=acme']) {
    [st, t] = await call(B, 'GET', p);
    ok(`B GET ${p} is refused`, st === 403 && !leak(t), `${st} ${t.slice(0, 80)}`);
}
// A's lead, sequence and file by guessed id
for (const p of ['/api/leads/1/messages', '/api/sequences?leadId=1', '/api/leads/1/files/1']) {
    [st, t] = await call(B, 'GET', p);
    ok(`B GET ${p} (A's id) is not found`, st === 404 && !leak(t), `${st} ${t.slice(0, 80)}`);
}

// ── Writes: B cannot change A ───────────────────────────────────────────────
const writes = [
    ['PUT', '/api/leads/1/stage', { stage: 'priority' }],
    ['DELETE', '/api/leads/1'],
    ['POST', '/api/generate-sequence', { leadId: 1 }],
    ['PUT', '/api/sequences', { id: 1, subject: 'pwned', body: 'pwned' }],
    ['PUT', '/api/sequences', { leadId: 1, email_number: 2, subject: 'pwned', body: 'pwned' }],
    ['POST', '/api/sequences/approve', { leadId: 1 }],
    ['POST', '/api/leads/1/messages', { body: 'pwned message' }],
    ['POST', '/api/leads/1/proposal', { action: 'save', body: 'pwned proposal text that is long enough' }],
    ['POST', '/api/leads/1/outcome', { outcome: 'lost', reason: 'pwned' }],
    ['POST', '/api/leads/1/replied'],
];
for (const [m, p, body] of writes) {
    [st, t] = await call(B, m, p, body);
    ok(`B ${m} ${p} on A's lead is not found`, st === 404 && !leak(t), `${st} ${t.slice(0, 80)}`);
}
ok('  A\'s lead row is unchanged', leadA() === leadBefore, leadA());
ok('  A\'s sequence is unchanged and none was added', JSON.stringify(db.prepare('SELECT subject, status FROM email_sequences WHERE lead_id = 1').all()) === '[{"subject":"acme subject","status":"draft"}]', JSON.stringify(db.prepare('SELECT * FROM email_sequences').all()));
ok('  no email went out for A\'s lead', !sent.some(s => JSON.stringify(s).includes('secret@acme-lead')), JSON.stringify(sent.map(s => s.to)));
[st, t] = await call(B, 'POST', '/api/config', { clientId: 'acme', settings: { systemPrompt: 'pwned', companyName: 'pwned' } });
ok('B POST /api/config for A is refused', st === 403, `${st} ${t}`);
[st, t] = await call(B, 'POST', '/api/crm-settings', { clientId: 'acme', default_campaign_mode: 'manual' });
ok('B POST /api/crm-settings for A is refused', st === 403, `${st} ${t}`);
[st, t] = await call(B, 'POST', '/api/mail-settings', { clientId: 'acme', fromEmail: 'evil@beta.test' });
ok('B POST /api/mail-settings naming A changes only B\'s sender', st === 200 && kv.get('mail:acme') === kvBefore.mail && JSON.parse(kv.get('mail:beta')).fromEmail === 'evil@beta.test', `${st} ${kv.get('mail:acme')}`);
[st, t] = await call(B, 'POST', '/api/installations', { clientId: 'acme', allowedDomains: ['beta.test'] });
ok('B POST /api/installations naming A changes only B\'s list', kv.get('client:acme') === kvBefore.cfg, `${st} ${kv.get('client:acme')}`);
const before = db.prepare("SELECT COUNT(*) n FROM leads WHERE client_id = 'acme'").get().n;
[st, t] = await call(B, 'POST', '/api/test-lead', { clientId: 'acme', email: 'x@y.test' });
ok('B POST /api/test-lead naming A puts the lead under B', st === 200 && db.prepare("SELECT COUNT(*) n FROM leads WHERE client_id = 'acme'").get().n === before && db.prepare("SELECT COUNT(*) n FROM leads WHERE client_id = 'beta' AND email = 'x@y.test'").get().n === 1, `${st} ${t}`);
ok('  A\'s chatbot settings are unchanged', kv.get('client:acme') === kvBefore.cfg, kv.get('client:acme'));
ok('  A\'s CRM settings are unchanged', db.prepare("SELECT default_campaign_mode m FROM crm_settings WHERE client_id = 'acme'").get().m === 'ai');

// ── Admin routes refuse a client outright ───────────────────────────────────
const adminOnly = [
    ['GET', '/api/admin/clients'], ['GET', '/api/admin/used-emails'], ['GET', '/api/admin/clients/acme/history'], ['GET', '/api/admin/models'],
    ['GET', '/api/site-settings'], ['GET', '/api/analytics/visitors'], ['GET', '/api/mail-settings?site=1'],
    ['DELETE', '/api/admin/clients/acme', { confirm: 'acme' }], ['POST', '/api/admin/clients/acme/plan', { plan: 'free' }],
    ['POST', '/api/admin/used-emails/release', { email: 'owner@acme.test' }], ['POST', '/api/admin/models', {}],
    ['POST', '/api/site-settings', { companyName: 'pwned' }], ['POST', '/api/mail-settings?site=1', { fromEmail: 'evil@beta.test' }],
];
for (const [m, p, body] of adminOnly) {
    [st, t] = await call(B, m, p, body);
    ok(`B ${m} ${p} is refused as admin-only`, st === 403 && !leak(t), `${st} ${t.slice(0, 80)}`);
}
ok('  A still exists after the refused delete', kv.has('client:acme') && !!db.prepare("SELECT 1 FROM leads WHERE client_id = 'acme'").get());

// ── Sessions that are not B's own ───────────────────────────────────────────
const forged = await mod.signJWT({ role: 'admin', clientId: 'agency_demo', userId: 2, sessionId: 'sb' }, 'not-the-secret');
[st] = await call(forged, 'GET', '/api/leads');
ok('a session signed with another key is refused', st === 401, st);
const noClient = await mod.signJWT({ role: 'client', userId: 3 }, 'x');
[st, t] = await call(noClient, 'GET', '/api/leads');
ok('a client session with no client sees no one\'s leads', st === 200 && JSON.parse(t).length === 0, `${st} ${t.slice(0, 80)}`);
[st, t] = await call(noClient, 'GET', '/api/conversations');
ok('  nor anyone\'s conversations', st === 403 && !leak(t), `${st} ${t.slice(0, 80)}`);
