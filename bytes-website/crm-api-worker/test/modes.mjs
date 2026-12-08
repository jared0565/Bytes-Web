import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const db = new DatabaseSync(':memory:'); const now = Date.now();
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
INSERT INTO crm_settings VALUES ('acme','ai',1,'pro',0,0);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
INSERT INTO leads (id, client_id, name, email, service, budget, summary, is_verified, verification_token, pipeline_stage, timestamp) VALUES (1,'acme','Priya Shah','priya@clinic.com','Website','Pending','Wants a clinic site',0,'tok-1','lead',${now - 3600e3});
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT);`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const sent = []; let mxOk = true;
const kv = new Map([['client:acme', JSON.stringify({ mode: 'elite', companyName: 'Acme' })], ['client:beta', JSON.stringify({ mode: 'standard' })], ['client:gamma', JSON.stringify({ mode: 'pro' })], ['client:default', JSON.stringify({ mode: 'pro' })]]);
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k), list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
db.exec(`INSERT INTO crm_settings VALUES ('beta','ai',0,'business',0,0); INSERT INTO crm_settings VALUES ('gamma','ai',0,'free',0,0);`);
// acme is 'pro' plan from flow header
// The chatbot worker's model list, as LlmService.catalog gives it
const mdl = (id, extra = {}) => ({ id, name: id.toUpperCase(), provider: 'openai', providerName: 'OpenAI', available: true, efforts: ['low', 'medium', 'high'], inputPrice: 1, outputPrice: 5, ...extra });
const CATALOG = { models: [mdl('claude-haiku-5-5'), mdl('gpt-6-luna'), mdl('gemini-3.5-flash-lite'), mdl('claude-opus-5-5', { premium: true })], fallbackModels: [mdl('gemini-3.5-flash-lite')],
  defaultModel: 'claude-haiku-5-5', emailDefaultModel: 'gpt-6-luna', emailFallbackModel: 'gemini-3.5-flash-lite',
  moves: [{ from: 'gpt-6-luna', id: 'gpt-6.1-luna', name: 'GPT-6.1 LUNA', inputPrice: 1, outputPrice: 5 }, { from: 'claude-opus-5-5', id: 'claude-opus-5-6', name: 'CLAUDE-OPUS-5-6', inputPrice: 4, outputPrice: 20 }] };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV, LLM: { testModels: async (items) => items.map(i => ({ model: i.model, effort: i.effort, ok: true, ms: 1 })), catalog: async () => JSON.parse(JSON.stringify(CATALOG)) } };
const ctx = { waitUntil: p => p };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const admin = await mod.signJWT({ role: 'admin' }, 'x'), client = await mod.signJWT({ role: 'client', clientId: 'acme' }, 'x');
const call = async (t, m, path, body) => { const r = await mod.__app.fetch(new Request('http://x' + path, { method: m, headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), env, ctx); return [r.status, await r.json()]; };
let [st, j] = await call(client, 'GET', '/api/config');
ok('legacy elite on Pro plan shows as AI (capped), client cannot set mode', j.mode === 'ai' && j.modesAllowed.join() === 'scripted,ai' && j.canSetMode === false, JSON.stringify([j.mode, j.modesAllowed]));
[st, j] = await call(client, 'POST', '/api/config', { settings: { mode: 'scripted', llmModel: 'claude-opus-5-5', llmEffort: 'high', services: ['  Teeth whitening ', 'Implants', 'Implants', ''] } });
const acme = JSON.parse(kv.get('client:acme'));
ok('client save ignores mode + model, keeps services', st === 200 && acme.mode === 'elite' && acme.llmModel === undefined && acme.llmEffort === undefined && JSON.stringify(acme.services) === '["Teeth whitening","Implants"]', kv.get('client:acme'));
[st, j] = await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { mode: 'ai_plus' } });
ok('admin cannot exceed plan', st === 403 && /AI Plus|Scripted, AI/.test(j.error), j.error);
[st, j] = await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { mode: 'scripted', llmModel: 'gpt-6-luna' } });
ok('admin can choose within plan (and assign a model)', st === 200 && JSON.parse(kv.get('client:acme')).mode === 'scripted' && JSON.parse(kv.get('client:acme')).llmModel === 'gpt-6-luna');
[st, j] = await call(admin, 'POST', '/api/admin/clients/acme/plan', { plan: 'business' });
ok('plan upgrade moves bot to the plan top mode', st === 200 && j.mode === 'ai_plus' && JSON.parse(kv.get('client:acme')).mode === 'ai_plus', JSON.stringify(j));
[st, j] = await call(admin, 'POST', '/api/admin/clients/acme/plan', { plan: 'free' });
ok('downgrade to free → scripted + badge', JSON.parse(kv.get('client:acme')).mode === 'scripted' && JSON.parse(kv.get('client:acme')).showBranding === true);
// migration
await mod.default.scheduled({ scheduledTime: Date.UTC(2026, 9, 10, 4, 7) }, env, { waitUntil: p => p }); await new Promise(r => setTimeout(r, 50));
ok('migration: standard on Business → scripted (admin choice kept), pro on Free → scripted, site pro → ai', JSON.parse(kv.get('client:beta')).mode === 'scripted' && JSON.parse(kv.get('client:gamma')).mode === 'scripted' && JSON.parse(kv.get('client:default')).mode === 'ai' && kv.has('migr:bot-modes-v1'), [kv.get('client:beta'), kv.get('client:gamma'), kv.get('client:default')].join(' | '));
[st, j] = await call(admin, 'POST', '/api/site-settings', { mode: 'ai_plus', services: ['Websites'] });
ok('site settings accept ai_plus + services', st === 200 && JSON.parse(kv.get('client:default')).mode === 'ai_plus' && JSON.parse(kv.get('client:default')).services[0] === 'Websites');
[st, j] = await call(admin, 'POST', '/api/site-settings', { mode: 'banana' }); ok('site rejects unknown mode', st === 400, st);

// ── A client sees its AI model only when an admin switches it on ─────────────
// The switch is per client and off unless an admin turns it on. Hiding the block on the page alone
// would leave the model readable in the browser's network panel, so the server leaves it out of
// what it sends the client.
const MODEL_KEYS = ['llmModel', 'llmEffort', 'draftModel', 'readModel'];
await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { llmEffort: 'high', draftModel: 'gpt-6-luna', readModel: 'gemini-3.5-flash-lite' } });
const modelBefore = JSON.parse(kv.get('client:acme')).llmModel;
ok('(setup) the client has a chat model and both email models', !!modelBefore && JSON.parse(kv.get('client:acme')).draftModel === 'gpt-6-luna', kv.get('client:acme'));
[st, j] = await call(client, 'GET', '/api/config');
ok('by default a client is not sent its model', st === 200 && j.modelShown === false && !MODEL_KEYS.some(k => k in j), JSON.stringify(j));
// A dashboard loaded before this change hides the block only on hideModel: true, so that is sent as well
ok('and is sent hideModel: true for a dashboard loaded before this change', j.hideModel === true, JSON.stringify(j));
// Records saved before this change carry the old switch, hideModel: false, from every Manage Clients
// save. That was the old default, not a choice to show the model, so it does not show it.
kv.set('client:acme', JSON.stringify({ ...JSON.parse(kv.get('client:acme')), hideModel: false }));
[st, j] = await call(client, 'GET', '/api/config');
ok('the old "not hidden" setting does not show it', st === 200 && j.modelShown === false && !MODEL_KEYS.some(k => k in j) && j.hideModel === true, JSON.stringify(j));
[st, j] = await call(admin, 'GET', '/api/config?clientId=acme');
ok('the admin sees the model and the switch, off', j.llmModel === modelBefore && j.showModel !== true && j.modelShown === true, JSON.stringify([j.llmModel, j.showModel, j.modelShown]));
[st, j] = await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { showModel: true } });
ok('an admin can switch it on for this client', st === 200 && JSON.parse(kv.get('client:acme')).showModel === true, `${st} ${kv.get('client:acme')}`);
[st, j] = await call(client, 'GET', '/api/config');
ok('switched on, the client is sent its model', st === 200 && j.modelShown === true && j.llmModel === modelBefore && j.llmEffort === 'high' && !('hideModel' in j), JSON.stringify(j));
[st, j] = await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { showModel: false } });
[st, j] = await call(client, 'GET', '/api/config');
ok('switched off again, it is not', st === 200 && j.modelShown === false && !MODEL_KEYS.some(k => k in j), JSON.stringify(j));
[st, j] = await call(client, 'POST', '/api/config', { settings: { showModel: true, companyName: 'Acme Two' } });
[st, j] = await call(client, 'GET', '/api/config');
ok('a client cannot switch it on', j.modelShown === false && j.companyName === 'Acme Two' && !('llmModel' in j), JSON.stringify([j.modelShown, j.companyName]));
ok('a client save while hidden does not wipe the models', JSON.parse(kv.get('client:acme')).llmModel === modelBefore && JSON.parse(kv.get('client:acme')).draftModel === 'gpt-6-luna', kv.get('client:acme'));
[st, j] = await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { showModel: 'yes' } });
ok('the switch is yes or no, nothing else', st === 400, `${st} ${JSON.stringify(j)}`);
// The status strip on the client's Chatbot page names the model too
[st, j] = await call(client, 'GET', '/api/chatbot/status');
ok('the status strip does not name the model while it is off', st === 200 && !('llmModel' in j) && j.modelShown === false && j.hideModel === true, JSON.stringify(j));
await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { showModel: true } });
[st, j] = await call(client, 'GET', '/api/chatbot/status');
ok('and names it while it is on', st === 200 && j.llmModel === modelBefore && j.modelShown === true, JSON.stringify(j));
await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { showModel: false } });
[st, j] = await call(admin, 'GET', '/api/chatbot/status?clientId=acme');
ok('the admin always gets it there', st === 200 && j.llmModel === modelBefore, JSON.stringify(j));

// ── The model list is for signed-in users: everything for an admin, a client's own model only when shown ──
// It used to be public (chatbot-api's /public/models) and named the platform's default chat model, the
// model of every client with no model of its own.
const ALL_IDS = CATALOG.models.map(x => x.id);
const named = (body) => ALL_IDS.filter(id => JSON.stringify(body).includes(id));
[st, j] = await call('', 'GET', '/api/models');
ok('no sign-in: no model list', st === 401 && !named(j).length, `${st} ${JSON.stringify(j)}`);
[st, j] = await call(client, 'GET', '/api/models');
ok('a client whose model is off gets no model list', st === 403 && !named(j).length, `${st} ${JSON.stringify(j)}`);
await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { showModel: true } });
[st, j] = await call(client, 'GET', '/api/models');
ok('switched on, a client gets only its own model', st === 200 && JSON.stringify(j.models.map(x => x.id)) === JSON.stringify([modelBefore]) && j.defaultModel === modelBefore, `${st} ${JSON.stringify(j)}`);
ok('and nothing about the platform defaults, the backups or the moves of other models', !('emailDefaultModel' in j) && !('emailFallbackModel' in j) && !(j.fallbackModels || []).length && JSON.stringify((j.moves || []).map(x => x.from)) === JSON.stringify([modelBefore]), JSON.stringify(j));
await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { llmModel: '' } });
[st, j] = await call(client, 'GET', '/api/models');
ok('a client with no model of its own gets the default chat model, which is the one that answers it', st === 200 && JSON.stringify(j.models.map(x => x.id)) === JSON.stringify(['claude-haiku-5-5']) && j.defaultModel === 'claude-haiku-5-5', `${st} ${JSON.stringify(j)}`);
[st, j] = await call(admin, 'GET', '/api/models');
ok('an admin gets the whole list', st === 200 && JSON.stringify(j) === JSON.stringify(CATALOG), `${st} ${JSON.stringify(j).slice(0, 200)}`);
await call(admin, 'POST', '/api/config', { clientId: 'acme', settings: { llmModel: modelBefore, showModel: false } });
