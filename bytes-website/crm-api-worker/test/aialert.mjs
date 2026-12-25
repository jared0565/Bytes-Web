// The chat server says that an AI company refused for lack of credit, or that no model answered: BytesFX is
// emailed, at most once a day for each problem.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
console.error = () => {}; console.warn = () => {}; // failures are caused on purpose
const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
const db = new DatabaseSync(':memory:');
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kv = new Map([['mail:agency_demo', JSON.stringify({ provider: 'resend', fromEmail: 'hello@bytesfx.com', apiKey: 're_x' })], ['mail:default', JSON.stringify({ provider: 'resend', fromEmail: 'hello@bytesfx.com', apiKey: 're_x' })]]);
const KV = { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k), list: async () => ({ keys: [], list_complete: true }) };
let sent = [], mailUp = true;
globalThis.fetch = async (u, o = {}) => { if (!String(u).includes('resend')) return new Response('{}'); if (!mailUp) return new Response('{"message":"down"}', { status: 500 }); sent.push(JSON.parse(o.body)); return new Response('{"id":"x"}'); };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV, RESEND_API_KEY: 're_x', ADMIN_EMAILS: 'boss@x.com' };
const tell = async (body, e = env, headers = {}) => (await mod.__app.fetch(new Request('http://x/api/webhooks/ai-trouble', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }), e, { waitUntil: p => p })).status;
const HOUR = 3600e3;

let st = await tell({ problem: 'credit', what: 'openrouter' });
ok('out of credit: BytesFX is emailed, with the company and where to add credit', st === 200 && sent.length === 1 && [sent[0].to].flat()[0] === 'boss@x.com' && /OpenRouter/.test(sent[0].subject) && sent[0].html.includes('https://openrouter.ai/settings/credits'), `${st} ${JSON.stringify(sent[0])}`);
await tell({ problem: 'credit', what: 'openrouter' }); skew = 23 * HOUR; await tell({ problem: 'credit', what: 'openrouter' });
ok('the same problem within a day sends nothing more', sent.length === 1, String(sent.length));
await tell({ problem: 'credit', what: 'anthropic' });
ok('another company is another problem', sent.length === 2 && /Anthropic/.test(sent[1]?.subject), sent[1]?.subject);
skew = 25 * HOUR; await tell({ problem: 'credit', what: 'openrouter' });
ok('a day later, a problem that is still there is emailed again', sent.length === 3, String(sent.length));
sent = []; await Promise.all([1, 2, 3, 4, 5].map(() => tell({ problem: 'down', what: 'chat' })));
ok('no model answers visitors: one email, however many chats fail at once', sent.length === 1 && /chat/i.test(sent[0].subject) && /saved/.test(sent[0].html), JSON.stringify(sent.map(m => m.subject)));
sent = []; await tell({ problem: 'down', what: 'email' });
ok('no model for emails has an email of its own', sent.length === 1 && /email/i.test(sent[0].subject), sent[0]?.subject);

mailUp = false; sent = []; await tell({ problem: 'credit', what: 'google' }); mailUp = true;
await tell({ problem: 'credit', what: 'google' }); const soon = sent.length;
skew += 11 * 60e3; await tell({ problem: 'credit', what: 'google' });
ok('an email that could not be sent is tried again after ten minutes, not a day', soon === 0 && sent.length === 1, `${soon} then ${sent.length}`);

sent = []; const bad = [];
for (const b of [{ problem: 'credit', what: '<b>x</b>' }, { problem: 'down', what: 'openrouter' }, { problem: 'other', what: 'chat' }, { problem: 'credit', what: 'constructor' }, { problem: 'constructor', what: 'name' }, {}, null]) bad.push(await tell(b));
ok('anything else is refused and sends nothing', bad.every(s => s === 400) && !sent.length, bad.join());
st = await tell({ problem: 'credit', what: 'openai' }, { ...env, WEBHOOK_SECRET: 'shared' });
ok('a call that is not signed is refused', st === 401 && !sent.length, String(st));
st = await tell({ problem: 'credit', what: 'openai' }, env, { Origin: 'https://ai.bytesfx.com' });
ok('it is open to the chat server, as the other webhooks are', st === 200 && sent.length === 1, String(st));
