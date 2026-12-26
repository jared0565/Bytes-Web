// What a visitor says after giving their email reaches the lead: the whole worker, with a stub that reads a chat perfectly.
// So these checks are about when the chat is read and what is written, not about how well a model reads.
import { DatabaseSync } from 'node:sqlite';
const worker = (await import('./bundle.mjs')).default;
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, c ? '' : JSON.stringify(x));
console.error = () => {}; console.warn = () => {};

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE leads (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, status TEXT DEFAULT 'new', timestamp INTEGER, pipeline_stage TEXT DEFAULT 'lead');
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, user_message TEXT, bot_response TEXT, timestamp INTEGER);`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const env = { GEMINI_API_KEY: 't', ADMIN_API_KEY: 'k', WEBHOOK_SECRET: 's', DB: { prepare: prep }, CLIENT_SETTINGS: { get: async (k) => (k === 'client:default' ? '{"mode":"ai"}' : null), put: async () => {} } };

let reads, told, gates, reader, brain;
const perfect = (t) => {
  const v = t.split('\n').filter((l) => l.startsWith('VISITOR: ')).map((l) => l.slice(9)), last = (re) => [...v].reverse().find((l) => re.test(l)) || '';
  const f = { name: (v.join(' ').match(/I am (\w+)/) || [])[1] || '', need: last(/website/), budget: last(/^[£$]?\d+\s*(k|pounds)?(-\d+k?)?$|\d+ pounds/i), timeline: last(/month|March/) };
  return { ...f, summary: `Wants: ${f.need}; when: ${f.timeline || '-'}; budget: ${f.budget || '-'}` };
};
const gem = (t) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] }));
globalThis.fetch = async (u, o) => {
  const url = String(u), b = o?.body ? JSON.parse(o.body) : {};
  if (url.includes('/webhooks/new-lead')) { told.push(b.leadId); return new Response('{}'); }
  if (url.includes('/webhooks/')) return new Response('{}');
  if ((b.system_instruction?.parts?.[0]?.text || '').startsWith('You extract facts')) {
    const n = ++reads; if (gates[n]) await gates[n].p;
    const f = reader(n, b.contents[0].parts[0].text); return f ? gem(JSON.stringify(f)) : new Response('{}', { status: 500 });
  }
  if (url.includes('generativelanguage')) { const out = brain(b.contents.at(-1).parts[0].text); return out ? gem('[business]\n' + out) : new Response('{}', { status: 500 }); }
  return new Response('{}', { status: 404 });
};
let seq = 0, waits = [];
const gate = () => { let open; return { p: new Promise((r) => { open = r; }), open: () => open() }; };
const start = (o = {}) => { reads = 0; told = []; gates = o.gates || {}; reader = o.reader || ((n, t) => perfect(t)); brain = o.brain || (() => 'Noted.'); return { ip: o.ip || '198.51.100.' + ++seq, me: `I am Kim, kim${seq}@shop.co` }; };
const post = async (c, message) => { const r = await (await worker.fetch(new Request('https://x/', { method: 'POST', headers: { Origin: 'https://web.bytesfx.com', 'CF-Connecting-IP': c.ip }, body: JSON.stringify({ message, clientId: 'default', sessionId: c.id }) }), env, { waitUntil: (p) => waits.push(p) })).json(); c.id = r.sessionId; await new Promise((r2) => setTimeout(r2, 3)); return r; };
const settle = async () => { while (waits.length) await Promise.all(waits.splice(0)); };
const tick = async () => { for (let i = 0; i < 80; i++) await new Promise((r) => setImmediate(r)); };
const say = async (c, ...m) => { for (const x of m) { await post(c, x); await settle(); } };
const lead = (c) => { const l = db.prepare('SELECT * FROM leads WHERE session_id = ?').all(c.id); return l.length === 1 ? l[0] : { none: l.length }; };
const SITE = 'I need a website';
let c, L;

// ─── What is said later ───────────────────────────────────────────────────────
c = start(); await say(c, c.me, SITE, 'next month', 'about 500 pounds'); L = lead(c);
ok('a budget given three messages after the email is on the lead', L.budget === 'about 500 pounds' && L.service === SITE && /next month/.test(L.summary) && /500/.test(L.summary) && told.length === 1, [L, told]);
for (const b of ['500', '£500', '5k', '2-3k']) for (const before of [[SITE], [SITE, 'next month', 'ok']]) { c = start(); await say(c, c.me, ...before, b); ok(`a budget typed as "${b}", ${before.length + 1} messages after the email`, lead(c).budget === b, lead(c)); }
c = start(); await say(c, c.me, SITE, 'about 500 pounds', 'next month', 'sorry, make that 900 pounds'); ok('a budget that is corrected later', lead(c).budget === 'sorry, make that 900 pounds', lead(c));
c = start({ reader: (n, t) => ({ ...perfect(t), summary: 'Kim wants a website.' }) }); await say(c, c.me, SITE, 'next month'); ok('timing that the summary leaves out is added to it', lead(c).summary === 'Kim wants a website. Timeline: next month', lead(c));
for (const w of ['Not specified', 'unknown', 'N/A', 'None.']) { c = start({ reader: (n, t) => (n === 4 ? { name: w, need: w, budget: w, timeline: w, summary: 'Kim asked about hosting.' } : perfect(t)) }); await say(c, c.me, SITE, 'about 500 pounds', 'and hosting?'); L = lead(c); ok(`"${w}" from the reader replaces nothing`, L.budget === 'about 500 pounds' && L.service === SITE && L.name === 'Kim' && L.summary === 'Kim asked about hosting.', L); }

// ─── Two at once ──────────────────────────────────────────────────────────────
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'by March'); await tick(); await post(c, 'about 500 pounds'); await tick(); const mid = lead(c).budget; g.open(); await settle(); L = lead(c);
  ok('a slow, older read does not write over a newer one', mid === 'about 500 pounds' && L.budget === mid && /500/.test(L.summary), [mid, L]); }
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, `${SITE}, 500 pounds`); await post(c, 'by March'); await tick(); await post(c, 'sorry, 900 pounds'); await tick(); g.open(); await settle(); ok('nor undo a correction', /900/.test(lead(c).budget) && /900/.test(lead(c).summary), lead(c)); }
{ const g = gate(); c = start({ gates: { 1: g } }); await post(c, `${c.me} ${SITE}`); await tick(); ok('the lead is saved, and announced, before anything is read', lead(c).email === c.me.split(', ')[1] && /website/.test(lead(c).summary) && told.length === 1, [lead(c), told]);
  await post(c, 'about 500 pounds'); await tick(); g.open(); await settle(); ok('what is said during the first read is kept', lead(c).budget === 'about 500 pounds' && lead(c).name === 'Kim' && told.length === 1, lead(c)); }
for (const n of [0, 1]) { const g = gate(); c = start({ gates: { 1: g } }); await post(c, `${c.me} ${SITE}`); await tick(); if (n) { await post(c, 'next month'); await tick(); } await post(c, 'my brother bob@farm.org pays for it'); await tick(); g.open(); await settle(); ok(`somebody named ${n + 1} message(s) later, during the first read, is not the lead`, lead(c).email === c.me.split(', ')[1], lead(c)); }
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'by March'); await tick(); db.prepare("UPDATE leads SET budget = '3000 (their email)' WHERE session_id = ?").run(c.id); g.open(); await settle(); ok('a budget from an emailed reply that came in during a read stays', lead(c).budget === '3000 (their email)' && /March/.test(lead(c).summary), lead(c)); }

// ─── Reads that fail ──────────────────────────────────────────────────────────
c = start({ gates: { 1: gate() } }); await post(c, `${c.me} ${SITE}`); await tick(); waits = []; ok('a first read that is cut off costs no lead', /website/.test(lead(c).summary), lead(c));
{ const real = globalThis.setTimeout; c = start({ gates: { 1: gate() } }); globalThis.setTimeout = (f, ms, ...a) => real(f, ms === 15000 ? 1 : ms, ...a); await post(c, `${c.me} ${SITE}`); const done = await Promise.race([settle().then(() => true), new Promise((r) => real(() => r(false), 500))]); globalThis.setTimeout = real; waits = []; ok('a read that never answers is given up after 15 seconds', done && /website/.test(lead(c).summary), [done, lead(c)]); }
c = start({ reader: (n, t) => (n === 4 || n === 5 ? null : perfect(t)) }); await say(c, c.me, SITE, 'next month', 'about 500 pounds'); L = lead(c);
ok("when the reader fails, the visitor's words are added to the AI's summary", L.summary === `Wants: ${SITE}; when: next month; budget: - They then wrote: "about 500 pounds"` && L.name === 'Kim' && L.service === SITE, L);
await say(c, 'with a shop'); ok('and the next words too', /"about 500 pounds" They then wrote: "with a shop"$/.test(lead(c).summary), lead(c));
await say(c, 'thanks'); L = lead(c); ok('and the next read that works puts it all in order', L.budget === 'about 500 pounds' && !/then wrote/.test(L.summary), L);
c = start({ brain: (m) => (/500/.test(m) ? '' : 'Noted.') }); await say(c, c.me, SITE, 'next month', 'about 500 pounds'); ok('the same when no model answers the visitor', /They then wrote: "about 500 pounds"$/.test(lead(c).summary), lead(c));
c = start({ reader: (n, t) => (n > 1 ? null : { ...perfect(t), summary: 'x'.repeat(590) }) }); await say(c, c.me, 'y'.repeat(490)); L = lead(c); ok('and the words fit', L.summary.length <= 600 && /^x{250}/.test(L.summary) && /y"$/.test(L.summary), L.summary.length);

// ─── When nothing is read or saved ────────────────────────────────────────────
{ const ip = '203.0.113.7'; for (let i = 0; i < 3; i++) { seq++; c = start({ ip }); await say(c, c.me); } seq++; c = start({ ip }); await say(c, c.me, SITE, 'next month', 'about 500 pounds', 'and a blog'); ok('no AI reads a chat whose lead was not saved', lead(c).none === 0 && reads === 0, [lead(c), reads]); }
c = start(); await say(c, 'hello', SITE, 'next month'); ok('nor one with no email in it', reads === 0, reads);
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'about 500 pounds'); await tick(); db.prepare('DELETE FROM leads WHERE session_id = ?').run(c.id); g.open(); await settle(); ok('a lead deleted during a read stays deleted', lead(c).none === 0, lead(c)); }
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'about 500 pounds'); await tick(); db.prepare('DELETE FROM chat_logs WHERE session_id = ?').run(c.id); g.open(); await settle(); ok('nothing from a chat deleted during a read is added to its lead', lead(c).budget === 'Not yet specified', lead(c)); }
