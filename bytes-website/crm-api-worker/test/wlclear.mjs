// Custom widget branding (name, accent colour, avatar) on Business and Enterprise: a field the owner
// empties is saved empty, and the widget then shows its own default. The Chatbot page sends an emptied
// field as ''. The save is merged into what is stored, so a field left out kept its old value.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT DEFAULT 'ai', auto_approve_campaigns INTEGER DEFAULT 0, plan TEXT DEFAULT 'free', trial_started_at INTEGER DEFAULT 0, trial_ends_at INTEGER DEFAULT 0);
INSERT INTO crm_settings (client_id, plan) VALUES ('acme', 'business');`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kv = new Map([
    ['client:acme', JSON.stringify({ companyName: 'Acme Co', mode: 'ai', widgetName: 'Acme Bot', widgetAccentColor: '#112233', widgetAvatar: 'https://cdn.acme.test/a.png' })],
    ['active_session:1', 'sa'],
]);
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k), list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV };
const call = async (t, m, path, body) => { const r = await mod.__app.fetch(new Request('http://x' + path, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: body && JSON.stringify(body) }), env, { waitUntil() {} }); return [r.status, await r.json().catch(() => ({}))]; };
const A = await mod.signJWT({ role: 'client', clientId: 'acme', userId: 1, sessionId: 'sa' }, 'x');
const stored = () => JSON.parse(kv.get('client:acme'));

// Control: the stored branding reaches the page
let [st, j] = await call(A, 'GET', '/api/config?clientId=acme');
ok('(the page is sent the stored branding)', st === 200 && j.widgetAvatar === 'https://cdn.acme.test/a.png' && j.whiteLabelEnabled === true, `${st} ${JSON.stringify(j)}`);

// A save that leaves the fields out keeps them: that is the merge the page has to work with
[st, j] = await call(A, 'POST', '/api/config', { clientId: 'acme', settings: { companyName: 'Acme Co' } });
ok('a save without the branding fields keeps them', st === 200 && stored().widgetName === 'Acme Bot', `${st} ${kv.get('client:acme')}`);

// The owner empties all three and saves
[st, j] = await call(A, 'POST', '/api/config', { clientId: 'acme', settings: { companyName: 'Acme Co', widgetName: '', widgetAccentColor: '', widgetAvatar: '' } });
const s = stored();
ok('an emptied name, colour and avatar are saved empty', st === 200 && s.widgetName === '' && s.widgetAccentColor === '' && s.widgetAvatar === '', `${st} ${JSON.stringify(j)} ${kv.get('client:acme')}`);
[st, j] = await call(A, 'GET', '/api/config?clientId=acme');
ok('and the page is sent them empty', st === 200 && !j.widgetName && !j.widgetAccentColor && !j.widgetAvatar, JSON.stringify(j));

// An avatar that is not an https address is still refused
[st, j] = await call(A, 'POST', '/api/config', { clientId: 'acme', settings: { widgetAvatar: 'javascript:alert(1)' } });
ok('a bad avatar is still refused', st === 400 && stored().widgetAvatar === '', `${st} ${JSON.stringify(j)}`);
