// What each AI call cost is added up by day, client, purpose and model (table ai_usage), whichever model answered.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./bundle.mjs');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const errors = []; console.error = (...a) => errors.push(a.join(' ')); console.warn = () => {};
const realNow = Date.now; let today = Date.parse('2026-12-25T10:00:00Z'); Date.now = () => today;

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE leads (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, status TEXT DEFAULT 'new', timestamp INTEGER, pipeline_stage TEXT DEFAULT 'lead', has_lightning_badge INTEGER, session_id TEXT);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, user_message TEXT, bot_response TEXT, timestamp INTEGER);`);
let costDown = false; // the cost table can't be written
const prep = (sql) => {
  const guard = () => { if (costDown && /ai_usage/.test(sql)) throw new Error('D1 is down'); };
  let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null,
    run: async () => { guard(); const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } };
  return o;
};
const kv = new Map([['client:default', '{"mode":"ai"}'], ['client:acme', '{"mode":"ai","companyName":"Acme","allowedDomains":["acme.test"]}'], ['client:plain', '{"mode":"scripted","companyName":"Plain","allowedDomains":["plain.test"]}']]);
const HAIKU = 'openrouter:anthropic/claude-haiku-5.5';
kv.set('platform:models', JSON.stringify({ chatDefault: HAIKU }));
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) };
const env = { GEMINI_API_KEY: 'g', OPENROUTER_API_KEY: 'o', ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'x', ADMIN_API_KEY: 'k', DB: { prepare: prep }, CLIENT_SETTINGS: KV };

// The AI companies. `says[model]` is the body of that model's answer; a number is a refusal with that status
const RECENT = Math.floor(realNow() / 1000) - 30 * 86400;
const LIST = [{ id: 'anthropic/claude-haiku-5.5', name: 'Anthropic: Claude Haiku 5.5', created: RECENT, pricing: { prompt: '0.0000001', completion: '0.0000005' } },
  { id: 'openai/gpt-6-luna', name: 'OpenAI: GPT-6 Luna', created: RECENT, pricing: { prompt: '0.0000001', completion: '0.0000005' } }];
let says = {};
const J = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (u, o) => {
  const url = String(u?.url || u), body = o?.body ? JSON.parse(o.body) : {};
  await new Promise(r => setImmediate(r));
  if (url.includes('/api/webhooks/')) return J({});
  if (url.includes('openrouter.ai/api/v1/models')) return J({ data: LIST });
  if (!o?.body) return J({ data: [], models: [] });
  const model = url.includes('openrouter.ai') ? `openrouter:${body.model}` : url.includes('generativelanguage') ? url.match(/models\/([^:]+):/)[1] : body.model;
  let out = says[model]; if (typeof out === 'function') out = out(body);
  return typeof out === 'number' || out === undefined ? J({ error: { message: 'down' } }, out || 500) : J(out);
};
const router = (text, usage) => ({ choices: [{ message: { content: text } }], usage });
const openai = router;
const google = (text, usageMetadata) => ({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata });
const claude = (model, text, usage, more = {}) => ({ id: 'm', type: 'message', role: 'assistant', model, content: text ? [{ type: 'text', text }] : [], stop_reason: 'end_turn', usage, ...more });

const waits = []; const ctx = { waitUntil: p => waits.push(p) };
const settle = async () => { await new Promise(r => setTimeout(r, 5)); while (waits.length) await Promise.all(waits.splice(0)); };
const rows = () => { try { return db.prepare('SELECT * FROM ai_usage ORDER BY day, client_id, kind, model').all(); } catch { return []; } };
const clear = () => { try { db.exec('DELETE FROM ai_usage'); } catch { /* not made yet */ } };
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-12;
const service = () => Object.assign(new mod.LlmService(), { env, ctx });
const email = async (args) => { clear(); let r; try { r = await service().complete({ system: 's', prompt: 'p', clientId: 'acme', ...args }); } catch (e) { r = { error: e.message }; } await settle(); return { r, rows: rows() }; };
let n = 0;
const chat = async (clientId, message, sessionId) => {
  const site = clientId === 'default' ? 'https://web.bytesfx.com' : `https://${clientId}.test`;
  const res = await mod.default.fetch(new Request('https://ai.bytesfx.com/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: site, 'CF-Connecting-IP': `198.51.100.${++n}` }, body: JSON.stringify({ message, clientId, sessionId }) }), env, ctx);
  return res.json();
};

// ─── What each company reports, and what it costs ─────────────────────────────
let t;
says = { 'gpt-6.1-terra': openai('Hi', { prompt_tokens: 1000, completion_tokens: 200 }) };
t = await email({ model: 'gpt-6.1-terra' });
let x = t.rows[0] || {};
ok('OpenAI: tokens at the price per million', t.rows.length === 1 && x.day === '2026-12-25' && x.client_id === 'acme' && x.kind === 'email' && x.model === 'gpt-6.1-terra' && x.calls === 1 && x.tokens_in === 1000 && x.tokens_out === 200 && near(x.cost, 0.001 + 0.001) && x.unpriced === 0, JSON.stringify(t));
says = { 'gpt-6.1-terra': openai('Hi', { prompt_tokens: 300000, completion_tokens: 1000 }) };
x = (await email({ model: 'gpt-6.1-terra' })).rows[0] || {};
ok('a very long prompt costs the dearer price', near(x.cost, 0.6 + 0.0075), JSON.stringify(x));

says = { 'gemini-3.8-flash': google('Hi', { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 300, totalTokenCount: 1400 }) };
x = (await email({ model: 'gemini-3.8-flash' })).rows[0] || {};
ok('Google: thinking is paid for as output', x.tokens_in === 1000 && x.tokens_out === 400 && near(x.cost, 0.00075 + 0.0015), JSON.stringify(x));
today = Date.parse('2027-01-01T00:00:01Z');
x = (await email({ model: 'gemini-3.8-flash' })).rows[0] || {};
ok('a new price counts from its day', x.day === '2027-01-01' && near(x.cost, 0.0015 + 0.003), JSON.stringify(x));
today = Date.parse('2026-12-25T10:00:00Z');

says = { 'claude-haiku-5-5': claude('claude-haiku-5-5', 'Hi', { input_tokens: 1000, cache_read_input_tokens: 500, cache_creation_input_tokens: 500, output_tokens: 100 }) };
x = (await email({ model: 'claude-haiku-5-5' })).rows[0] || {};
ok('Anthropic: input read from or written to its cache is counted too', x.tokens_in === 2000 && near(x.cost, 0.0002 + 0.00005), JSON.stringify(x));
says = { 'claude-haiku-5-5': claude('claude-haiku-5-5-20260901', 'Hi', { input_tokens: 1000, output_tokens: 100 }) };
x = (await email({ model: 'claude-haiku-5-5' })).rows[0] || {};
ok('Anthropic answers with a dated model name: it is still the same model, at its price', x.model === 'claude-haiku-5-5' && near(x.cost, 0.0001 + 0.00005) && x.unpriced === 0, JSON.stringify(x));
const hop = (type, model, i, o) => ({ type, model, input_tokens: i, output_tokens: o, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
says = { 'claude-opus-5-5': claude('claude-sonnet-5-5', 'Hi', { input_tokens: 1000, output_tokens: 100, iterations: [hop('message', 'claude-opus-5-5', 1000, 50), hop('fallback_message', 'claude-sonnet-5-5', 1000, 100)] }) };
t = await email({ model: 'claude-opus-5-5' });
ok('Anthropic hands a declined call to another model: each is counted at its own price', t.rows.length === 2 && near(t.rows[0].cost, 0.004 + 0.001) && t.rows[1].model === 'claude-sonnet-5-5' && near(t.rows[1].cost, 0.002 + 0.001), JSON.stringify(t.rows));
says = { 'claude-opus-5-5': claude('claude-sonnet-5-5', 'Hi', { input_tokens: 1000, output_tokens: 100, iterations: [hop('message', 'claude-opus-5-5', 1000, 0), hop('fallback_message', 'claude-sonnet-5-5', 1000, 100)] }) };
t = await email({ model: 'claude-opus-5-5' });
ok('an attempt that wrote nothing is not billed, so it is not counted', t.rows.length === 1 && t.rows[0].model === 'claude-sonnet-5-5', JSON.stringify(t.rows));

says = { [HAIKU]: router('Hi', { prompt_tokens: 1000, completion_tokens: 100, cost: 0.00042 }) };
x = (await email({ model: HAIKU })).rows[0] || {};
ok("OpenRouter: its own figure is used, not the list price", x.model === HAIKU && x.tokens_in === 1000 && near(x.cost, 0.00042), JSON.stringify(x));
says = { [HAIKU]: router('Hi', { prompt_tokens: 1000, completion_tokens: 100, cost: 0.00001, is_byok: true, cost_details: { upstream_inference_cost: 0.0004 } }) };
x = (await email({ model: HAIKU })).rows[0] || {};
ok("OpenRouter with a company's own key: that company's charge is added", near(x.cost, 0.00041), JSON.stringify(x));
says = { [HAIKU]: router('Hi', { prompt_tokens: 1000, completion_tokens: 100 }) };
x = (await email({ model: HAIKU })).rows[0] || {};
ok('OpenRouter gives no figure: the list price is used', near(x.cost, 0.0001 + 0.00005), JSON.stringify(x));

// ─── Calls that can't be priced, and calls that failed ────────────────────────
says = { [HAIKU]: router('Hi') };
t = await email({ model: HAIKU }); x = t.rows[0] || {};
ok('no usage in the answer: the call counts as one with no known cost, never as free', t.r.text === 'Hi' && x.calls === 1 && x.unpriced === 1 && x.cost === 0, JSON.stringify(t));
says = { 'openrouter:some/unlisted': router('Hi', { prompt_tokens: 10, completion_tokens: 10 }) };
x = (await email({ model: 'openrouter:some/unlisted' })).rows[0] || {};
ok('a model with no known price counts as one with no known cost', x.unpriced === 1 && x.tokens_in === 10, JSON.stringify(x));
says = { 'gpt-6.1-terra': openai('', { prompt_tokens: 1000, completion_tokens: 4096 }), 'gemini-3.5-flash-lite': google('Backup', { promptTokenCount: 1000, candidatesTokenCount: 10, totalTokenCount: 1010 }) };
t = await email({ model: 'gpt-6.1-terra' });
ok('an answer with no text is still paid for, and so is the backup that answered', t.r.text === 'Backup' && t.rows.length === 2 && t.rows.every(r => r.cost > 0 && r.calls === 1), JSON.stringify(t));
says = { 'claude-opus-5-5': claude('claude-opus-5-5', '', { input_tokens: 100, output_tokens: 20 }, { stop_reason: 'refusal' }), 'gemini-3.5-flash-lite': google('Backup', { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 }) };
t = await email({ model: 'claude-opus-5-5' });
ok('a refusal part-way through is paid for', t.rows.some(r => r.model === 'claude-opus-5-5' && r.cost > 0), JSON.stringify(t.rows));
says = { 'gpt-6.1-terra': 402, 'gemini-3.5-flash-lite': google('Backup', { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 }) };
t = await email({ model: 'gpt-6.1-terra' });
ok('a call the company turned away is not counted', t.rows.length === 1 && t.rows[0].model === 'gemini-3.5-flash-lite', JSON.stringify(t.rows));
t = await email({ model: 'gemini-3.5-flash-lite', clientId: undefined });
ok('a caller that names no client is kept apart, not charged to BytesFX', t.rows[0]?.client_id === '', JSON.stringify(t.rows));

// ─── The chat ─────────────────────────────────────────────────────────────────
clear();
says = { [HAIKU]: (b) => router('[business] Hello', b.messages[0].content.includes('Acme') ? { prompt_tokens: 7, completion_tokens: 1, cost: 0.007 } : { prompt_tokens: 3, completion_tokens: 1, cost: 0.003 }) };
await Promise.all([chat('default', 'Hello, what do you do?'), chat('acme', 'Hello, what do you do?'), chat('acme', 'Are you open today?'), chat('default', 'What does it cost?'), chat('acme', 'Where are you?')]);
await settle();
t = rows();
ok('chats at the same moment are each counted for their own client', t.length === 2 && t[0].client_id === 'acme' && t[0].calls === 3 && near(t[0].cost, 0.021) && t[0].tokens_in === 21 && t[1].client_id === 'default' && t[1].calls === 2 && near(t[1].cost, 0.006) && t.every(r => r.kind === 'chat'), JSON.stringify(t));

clear(); says['gemini-3.5-flash-lite'] = google('{"name":"Ann"}', { promptTokenCount: 500, candidatesTokenCount: 20, totalTokenCount: 520 }); says['claude-haiku-5-5'] = claude('claude-haiku-5-5', '{"name":"Ann"}', { input_tokens: 500, output_tokens: 20 });
await chat('acme', 'I need a website, ann@acme-buyer.com'); await settle(); t = rows();
ok('reading the details out of a chat is counted apart from the reply, for the same client', t.map(r => `${r.client_id}:${r.kind}:${r.calls}`).join() === 'acme:chat:1,acme:lead:1' && t[1].cost > 0, JSON.stringify(t));

clear(); says = { 'gemini-3.5-flash-lite': google('[business] From Google', { promptTokenCount: 1000, candidatesTokenCount: 100, totalTokenCount: 1100 }) };
let a = await chat('acme', 'Do you do weekends?'); await settle(); t = rows();
ok('Google as the chat backup is counted', a.response === 'From Google' && t.length === 1 && t[0].model === 'gemini-3.5-flash-lite' && t[0].kind === 'chat' && near(t[0].cost, 0.0003 + 0.00025), JSON.stringify([a, t]));
clear(); await chat('plain', 'Hello there'); await settle();
ok('a chatbot without AI costs nothing', rows().length === 0, JSON.stringify(rows()));

costDown = true; clear(); errors.length = 0; a = await chat('acme', 'Do you deliver?'); await settle(); costDown = false;
ok('a cost that could not be saved changes nothing for the visitor, and is logged', a.response === 'From Google' && errors.some(e => /AI cost/.test(e)), JSON.stringify([a, errors]));
ok('no words from the chat are in the cost table', !/weekend|deliver|ann@/i.test(JSON.stringify(rows())) && rows().every(r => Object.keys(r).join() === 'day,client_id,kind,model,calls,tokens_in,tokens_out,cost,unpriced'), Object.keys(rows()[0] || {}).join());

// ─── Model tests are BytesFX's own cost ───────────────────────────────────────
clear(); says = { 'gpt-6-luna': openai('ready', { prompt_tokens: 20, completion_tokens: 2 }) };
await service().testModels([{ model: 'gpt-6-luna', effort: 'medium' }]); await settle(); t = rows();
ok('the test before a model is saved is counted as a BytesFX test', t.length === 1 && t[0].client_id === 'default' && t[0].kind === 'test' && t[0].cost > 0, JSON.stringify(t));
