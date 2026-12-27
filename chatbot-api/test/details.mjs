// What a visitor says after giving their email reaches the lead: the whole worker, with a stub that reads a chat perfectly.
// So these checks are about when the chat is read and what is written, not about how well a model reads.
import { DatabaseSync } from 'node:sqlite';
const worker = (await import('./bundle.mjs')).default;
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, c ? '' : JSON.stringify(x));
console.error = () => {}; console.warn = () => {};

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE leads (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, status TEXT DEFAULT 'new', timestamp INTEGER, pipeline_stage TEXT DEFAULT 'lead');
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, user_message TEXT, bot_response TEXT, timestamp INTEGER);`);
let fault = null, slow = null; // a statement that fails once, and one that waits once
let mode = 'ai';
const prep = (sql) => { let a = []; const up = async () => { if (slow?.re.test(sql)) { const { p } = slow; slow = null; await p; } if (fault?.test(sql)) { fault = null; throw new Error('D1_ERROR: Network connection lost.'); } }; const o = { bind: (...x) => { a = x; return o; }, all: async () => { await up(); return { results: db.prepare(sql).all(...a) }; }, first: async () => { await up(); return db.prepare(sql).get(...a) ?? null; }, run: async () => { await up(); const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const env = { GEMINI_API_KEY: 't', ADMIN_API_KEY: 'k', WEBHOOK_SECRET: 's', DB: { prepare: prep }, CLIENT_SETTINGS: { get: async (k) => (k === 'client:default' ? JSON.stringify({ mode }) : null), put: async () => {} } };

let reads, told, gates, reader, brain, hold;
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
  if (url.includes('generativelanguage')) { await hold(b.contents.at(-1).parts[0].text); const out = brain(b.contents.at(-1).parts[0].text); return out ? gem(/^\[/.test(out) ? out : '[business]\n' + out) : new Response('{}', { status: 500 }); }
  return new Response('{}', { status: 404 });
};
let seq = 0, waits = [];
const gate = () => { let open; return { p: new Promise((r) => { open = r; }), open: () => open() }; };
const start = (o = {}) => { reads = 0; told = []; gates = o.gates || {}; reader = o.reader || ((n, t) => perfect(t)); brain = o.brain || (() => 'Noted.'); hold = o.hold || (() => {}); fault = null; return { ip: o.ip || '198.51.100.' + ++seq, me: `I am Kim, kim${seq}@shop.co` }; };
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
for (const w of ['Not specified', 'unknown', 'N/A', 'None.', 'TBD', 'Not mentioned yet', 'No budget given', 'to be confirmed', { min: 1500 }, ['x'], null]) { c = start({ reader: (n, t) => (n === 4 ? { name: w, need: w, budget: w, timeline: w, summary: 'Kim asked about hosting.' } : perfect(t)) }); await say(c, c.me, SITE, 'about 500 pounds', 'and hosting?'); L = lead(c); ok(`${JSON.stringify(w)} from the reader replaces nothing`, L.budget === 'about 500 pounds' && L.service === SITE && L.name === 'Kim' && L.summary === 'Kim asked about hosting.', L); }

c = start({ reader: (n, t) => ({ ...perfect(t), budget: 1500 }) }); await say(c, c.me); ok('a budget that comes as a number', lead(c).budget === '1500', lead(c));
const SAYS = (o) => ({ reader: (n, t) => ({ name: '', need: '', budget: '', timeline: '', summary: `Read ${n}.`, ...(o[n] || {}) }) }); // what each read finds
c = start(SAYS({ 1: { need: 'A brochure site' }, 2: { need: 'An online shop' } })); await say(c, c.me, 'make it a shop'); ok('a need that changes', lead(c).service === 'An online shop', lead(c));
for (const first of ['Not sure yet', 'about 300 pounds', 'TBD']) { c = start(SAYS({ 2: { budget: first }, 3: { budget: 'about 1500' } })); await say(c, c.me, first, 'about 1500'); ok(`a budget that goes from "${first}" to 1500 marks the lead as Priority`, lead(c).pipeline_stage === 'priority' && lead(c).budget === 'about 1500', lead(c)); }
c = start(SAYS({ 2: { budget: 'about 1500' }, 3: { budget: 'about 1500' }, 4: { budget: 'about 2000' } })); await say(c, c.me, 'about 1500'); db.prepare("UPDATE leads SET pipeline_stage = 'lead' WHERE session_id = ?").run(c.id); await say(c, 'ok', 'about 2000'); ok('a lead moved back to the Inbox stays there', lead(c).pipeline_stage === 'lead' && lead(c).budget === 'about 2000', lead(c));
for (const [was, now, stage] of [['£500', '5k', 'priority'], ['£900', '£5,000', 'priority'], ['£300', '£500', 'lead']]) { c = start(SAYS({ 2: { budget: was }, 3: { budget: now } })); await say(c, c.me, was, now); ok(`a budget that goes from ${was} to ${now}: ${stage}`, lead(c).pipeline_stage === stage && lead(c).budget === now, lead(c)); }
c = start(SAYS({ 2: { budget: '£5,000' }, 3: { budget: '5k' }, 4: { budget: '5000' } })); await say(c, c.me, '£5,000'); db.prepare("UPDATE leads SET pipeline_stage = 'lead' WHERE session_id = ?").run(c.id); await say(c, '5k', '5000'); ok('the same amount in other words does not take a lead out of the Inbox again', lead(c).pipeline_stage === 'lead' && lead(c).budget === '5000', lead(c));
{ const g = gate(); c = start(SAYS({ 2: { budget: '£5,000' }, 3: { budget: '£8,000' } })); await say(c, c.me, '£5,000'); db.prepare("UPDATE leads SET pipeline_stage = 'lead' WHERE session_id = ?").run(c.id); slow = { re: /UPDATE leads SET service|UPDATE leads SET budget/, p: g.p }; await post(c, 'make it 8'); await tick(); const held = !slow; db.prepare("UPDATE leads SET budget = '£300' WHERE session_id = ?").run(c.id); g.open(); await settle(); ok('a budget that changed while the new one was being saved is not taken for a high one', held && lead(c).pipeline_stage === 'priority' && lead(c).budget === '£8,000', [held, lead(c)]); }
{ const g = [gate(), gate()]; c = start({ gates: { 3: g[1] }, ...SAYS({ 2: { budget: 'about 1500' }, 3: { budget: '£1500' }, 4: { budget: '1500 pounds' } }) }); await say(c, c.me, 'about 1500'); db.prepare("UPDATE leads SET pipeline_stage = 'lead' WHERE session_id = ?").run(c.id);
  await post(c, 'still that'); await tick(); slow = { re: /UPDATE leads SET budget/, p: g[0].p }; await post(c, 'yes'); await tick(); const held = !slow; g[1].open(); await tick(); const mid = lead(c).budget; g[0].open(); await settle(); ok('nor do two messages that are saved at once', held && mid === '£1500' && lead(c).budget === '1500 pounds' && lead(c).pipeline_stage === 'lead', [held, mid, lead(c)]); }
{ let n = 0; c = start(SAYS({ 2: { budget: '£5,000', need: 'A shop' } })); await say(c, c.me); const again = () => { slow = { re: /UPDATE leads SET service/, p: { then: (go) => { db.prepare('UPDATE leads SET budget = ? WHERE session_id = ?').run(`£${++n}`, c.id); if (n < 20) again(); go(); } } }; }; again(); await say(c, 'a shop, £5,000'); slow = null; ok('a budget that keeps changing meanwhile does not keep the details out', n < 10 && lead(c).service === 'A shop' && lead(c).budget === '£5,000', [n, lead(c)]); }
c = start(SAYS({ 2: { budget: '£5,000' } })); await say(c, c.me); fault = /SELECT budget FROM leads/; await say(c, '£5,000'); ok('the database fails once while the saved budget is read', fault === null && lead(c).pipeline_stage === 'priority', [String(fault), lead(c)]);
c = start(SAYS({ 1: { name: 'Kim' }, 2: { name: 'Bob', budget: 'about 1500' } })); await say(c, c.me); db.prepare("UPDATE leads SET pipeline_stage = 'won' WHERE session_id = ?").run(c.id); await say(c, 'Bob says about 1500'); ok('a name already known stays, and so does the stage of a lead that was moved on', lead(c).name === 'Kim' && lead(c).pipeline_stage === 'won' && lead(c).budget === 'about 1500', lead(c));
c = start(SAYS({ 2: { budget: 'about 1500' } })); await say(c, c.me); db.prepare('UPDATE leads SET budget = NULL, pipeline_stage = NULL, summary = NULL, service = NULL WHERE session_id = ?').run(c.id); await say(c, 'about 1500'); ok('a lead with empty columns is filled in', lead(c).budget === 'about 1500' && lead(c).pipeline_stage === 'priority' && lead(c).summary === 'Read 2.', lead(c));

// ─── What they need, when it is long ─────────────────────────────────────────
// The lead keeps 120 characters of it, and it is read in emails, proposals and the dashboard: it must not stop in mid sentence
const need = async (text) => { c = start(SAYS({ 1: { need: text } })); await say(c, c.me); return lead(c).service; };
const LONG = 'A new website for a small bakery showing cakes and opening hours; asked about photo help, online cake ordering';
for (const [what, text, kept] of [
  ['ends at the last whole phrase', `${LONG}, and working with shops outside London`, LONG],
  ['of 120 characters stays whole', `${LONG}, `.padEnd(120, 'x'), `${LONG}, `.padEnd(120, 'x')],
  ['is not cut inside a price', `${'A shop that sells handmade wooden furniture and garden tables to hotels and restaurants with a total price of '}£10,500,000 a year`, 'A shop that sells handmade wooden furniture and garden tables to hotels and restaurants with a total price'],
  ['with only an early comma keeps more than that', 'Hi, we would like a completely new website for our family bakery in the old town that shows all of our cakes and the opening hours', 'Hi, we would like a completely new website for our family bakery in the old town that shows all of our cakes'],
  ['keeps a word that ends at character 120', `${'word '.repeat(23)}words more`, `${'word '.repeat(23)}words`],
  ['without spaces is cut at 120', 'x'.repeat(200), 'x'.repeat(120)],
]) { const got = await need(text); ok(`a need that ${what}`.replace('that of', 'of').replace('that with', 'with'), got === kept, got); }
c = start(SAYS({ 2: { need: `${LONG}, and working with shops outside London` } })); await say(c, c.me, 'and more'); ok('the same when a later message is read', lead(c).service === LONG, lead(c));
mode = 'scripted'; c = start(); await say(c, 'we bake cakes for weddings and birthdays in a small town by the sea, people phone us all day long about prices, which takes far too much time', c.me); ok('and for a scripted bot', lead(c).service === 'we bake cakes for weddings and birthdays in a small town by the sea, people phone us all day long about prices', lead(c)); mode = 'ai';

// ─── Two at once ──────────────────────────────────────────────────────────────
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'by March'); await tick(); await post(c, 'about 500 pounds'); await tick(); const mid = lead(c).budget; g.open(); await settle(); L = lead(c);
  ok('a slow, older read does not write over a newer one', mid === 'about 500 pounds' && L.budget === mid && /500/.test(L.summary), [mid, L]); }
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, `${SITE}, 500 pounds`); await post(c, 'by March'); await tick(); await post(c, 'sorry, 900 pounds'); await tick(); g.open(); await settle(); ok('nor undo a correction', /900/.test(lead(c).budget) && /900/.test(lead(c).summary), lead(c)); }
{ const g = gate(); c = start({ gates: { 1: g } }); await post(c, `${c.me} ${SITE}`); await tick(); ok('the lead is saved, and announced, before anything is read', lead(c).email === c.me.split(', ')[1] && /website/.test(lead(c).summary) && told.length === 1, [lead(c), told]);
  await post(c, 'about 500 pounds'); await tick(); g.open(); await settle(); ok('what is said during the first read is kept', lead(c).budget === 'about 500 pounds' && lead(c).name === 'Kim' && told.length === 1, lead(c)); }
for (const n of [0, 1]) { const g = gate(); c = start({ gates: { 1: g } }); await post(c, `${c.me} ${SITE}`); await tick(); if (n) { await post(c, 'next month'); await tick(); } await post(c, 'my brother bob@farm.org pays for it'); await tick(); g.open(); await settle(); ok(`somebody named ${n + 1} message(s) later, during the first read, is not the lead`, lead(c).email === c.me.split(', ')[1], lead(c)); }
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'by March'); await tick(); db.prepare("UPDATE leads SET budget = '3000 (their email)' WHERE session_id = ?").run(c.id); g.open(); await settle(); ok('a budget from an emailed reply that came in during a read stays', lead(c).budget === '3000 (their email)' && /March/.test(lead(c).summary), lead(c)); }

{ const g = gate(); c = start({ gates: { 2: g }, ...SAYS({ 2: { need: 'A shop', budget: '700' }, 3: {} }) }); await say(c, c.me); await post(c, 'a shop, 700'); await tick(); await post(c, 'thanks'); await tick(); g.open(); await settle(); L = lead(c); ok('an older read still fills in what is empty', L.service === 'A shop' && L.budget === '700' && L.summary === 'Read 3.', L); }
{ const g = gate(); c = start({ gates: { 2: g }, ...SAYS({ 1: { need: 'A site' }, 2: { need: 'A shop' }, 3: { need: 'An app' } }) }); await say(c, c.me); await post(c, 'a shop'); await tick(); await post(c, 'no, an app'); await tick(); g.open(); await settle(); ok('and does not change a need back', lead(c).service === 'An app', lead(c)); }
{ const g = gate(); c = start({ gates: { 2: g }, reader: (n, t) => (n === 3 ? null : { need: ['', 'A brochure site', 'An online shop'][n], budget: ['', '900', '2000'][n], summary: `Read ${n}.` }) }); await say(c, c.me); await post(c, 'make it an online shop, 2000'); await tick(); await post(c, 'thank you so much'); await tick(); g.open(); await settle(); L = lead(c); ok('a change is on the lead also when the next message cannot be read', L.service === 'An online shop' && L.budget === '2000' && L.pipeline_stage === 'priority' && L.summary === 'Read 2. They then wrote: "thank you so much"', L); }
{ const g = gate(); c = start({ gates: { 2: g }, reader: (n, t) => (n === 3 ? null : { budget: ['', '900', '2000'][n], summary: `Read ${n}.` }) }); await say(c, c.me); await post(c, 'make it 2000'); await tick(); await post(c, 'in March'); await tick(); g.open(); await settle(); ok('nor does a next message that cannot be read stop the read before it', lead(c).budget === '2000' && lead(c).summary === 'Read 2. They then wrote: "in March"', lead(c)); }
{ const g = gate(); c = start({ gates: { 2: g }, ...SAYS({ 1: { budget: '900' }, 2: { budget: '2000' } }), brain: (m) => (/casino/.test(m) ? '[spam]\nNo.' : 'Noted.') }); await say(c, c.me); await post(c, 'make it 2000'); await tick(); await post(c, 'casino casino'); await tick(); g.open(); await settle(); ok('spam that follows does not stop a read', lead(c).budget === '2000', lead(c)); }
{ const g = gate(); c = start({ gates: { 2: g }, ...SAYS({ 1: { budget: '900' }, 2: { budget: '500' } }) }); await say(c, c.me); await post(c, 'or 500'); await tick(); db.prepare("UPDATE leads SET budget = '3000', last_reply_at = ? WHERE session_id = ?").run(Date.now(), c.id); g.open(); await settle(); await say(c, 'thanks'); ok('a budget from an emailed reply is not replaced by one from the chat', lead(c).budget === '3000' && lead(c).summary === 'Read 3.', lead(c)); }
{ const g = gate(); c = start({ gates: { 2: g } }); await say(c, c.me); await post(c, 'about 1500 pounds'); await tick(); waits = []; ok('a later read that is cut off does not lose the words', /They then wrote: "about 1500 pounds"$/.test(lead(c).summary), lead(c)); }

for (const first of ['A', 'B']) { // the next message is sent before the reply to the last one
  const g = { A: gate(), B: gate() }; c = start({ hold: (m) => (/2000/.test(m) ? g.A.p : /thanks/.test(m) ? g.B.p : null) }); await say(c, c.me, SITE, '900'); const a = post(c, 'make it 2000 pounds'); await tick(); const b = post(c, 'and thanks'); await tick();
  g[first].open(); await (first === 'A' ? a : b); await tick(); g[first === 'A' ? 'B' : 'A'].open(); await Promise.all([a, b]); await settle(); ok(`two messages at once, ${first === 'A' ? 'first' : 'second'} one answered first: nothing is lost`, /2000/.test(lead(c).budget) && /2000/.test(lead(c).summary) && lead(c).pipeline_stage === 'priority', lead(c)); }
{ const g = gate(); c = start({ hold: (m) => (/March/.test(m) ? g.p : null), brain: (m) => (/casino/.test(m) ? '[spam]\nNo.' : 'Noted.') }); await say(c, c.me, SITE, '900 pounds'); const a = post(c, 'by March'); await tick(); await post(c, 'casino casino, budget 1500 pounds'); await tick(); g.open(); await a; await settle(); ok('spam sent before the reply to the last message is not read', lead(c).budget === '900 pounds' && lead(c).pipeline_stage === 'lead' && /March/.test(lead(c).summary) && !/casino/.test(lead(c).summary), lead(c)); }
c = start(SAYS({ 1: { budget: '900' }, 2: { budget: '2000' } })); await say(c, c.me); db.prepare('UPDATE leads SET last_reply_at = ? WHERE session_id = ?').run(Date.now(), c.id); await say(c, 'make it 2000'); ok('a budget from the chat that is not saved as the budget, as they replied by email, is in the summary', lead(c).budget === '900' && lead(c).summary === 'Read 2. Budget given in the chat: 2000', lead(c));

// ─── After the last message ───────────────────────────────────────────────────
// A chat that is over still tells a visitor who gave their email that the team has their details. What they write then is
// not logged and no AI reads it, so the lead is the only place it can be.
const DETAILS = 'Thanks for chatting! The team has your details and will reply by email.';
const rowsOf = (c) => db.prepare('SELECT COUNT(*) AS n FROM chat_logs WHERE session_id = ?').get(c.id).n;
const fill = async (c, from = 2) => { for (let i = from; i <= 10; i++) await say(c, `point ${i} about the site`); };
c = start(); await say(c, `${c.me} ${SITE}`); await fill(c); { const had = lead(c).summary, n = reads, texts = [];
  for (const m of ['my budget is now £5,000', '07700 900123', '👍']) { texts.push((await post(c, m)).response); await settle(); } L = lead(c);
  ok('what is written after the last message of a chat is on the lead', L.summary === `${had} After the chat ended they wrote: "my budget is now £5,000" After the chat ended they wrote: "07700 900123"`, L);
  ok('the visitor is told the same as before, and nothing is logged, read or announced', texts.every((t) => t === DETAILS) && rowsOf(c) === 10 && reads === n && told.length === 1, [texts, rowsOf(c), reads - n, told]);
  for (let i = 0; i < 40; i++) await say(c, `${i} `.padEnd(500, 'z')); L = lead(c); ok('however much is written, what the lead said before stays', L.summary.startsWith(`${had} After the chat ended they wrote: "my budget`) && L.summary.length <= 6000 && L.summary.length > 5000, [L.summary.length, L.summary.slice(0, 200)]); }
c = start({ brain: (m) => (/weather/.test(m) ? '[offtopic]\nNo.' : 'Noted.') }); await say(c, `${c.me} ${SITE}`, 'the weather?', 'the weather again?'); { const t = (await post(c, 'sorry, call me on 07700 900123')).response; await settle(); ok('the same in a chat that was closed as off-topic', t === DETAILS && /After the chat ended they wrote: "sorry, call me on 07700 900123"$/.test(lead(c).summary) && rowsOf(c) === 3, [t, lead(c)]); }
mode = 'scripted'; c = start(); await say(c, 'a new website for my shop', c.me, 'by March', '900'); await fill(c, 5); await say(c, 'and a blog please'); ok('and for a scripted bot', rowsOf(c) === 10 && lead(c).budget === '900' && /After the chat ended they wrote: "and a blog please"$/.test(lead(c).summary), [rowsOf(c), lead(c)]); mode = 'ai';
{ const g = gate(); c = start({ gates: { 10: g } }); await say(c, `${c.me} ${SITE}`); for (let i = 2; i < 10; i++) await say(c, `point ${i}`); await post(c, 'about 1500 pounds'); await tick(); await post(c, 'and call me after 5'); await tick(); g.open(); await settle(); L = lead(c);
  ok('written while the last message is still being read, it is kept', L.budget === 'about 1500 pounds' && /^Wants: .* After the chat ended they wrote: "and call me after 5"$/.test(L.summary), L); }
for (const [what, re] of [['looking for the lead', /SELECT id FROM leads/], ['adding the words', /UPDATE leads SET summary/]]) { c = start(); await say(c, `${c.me} ${SITE}`); await fill(c); fault = re; await say(c, 'my number is 07700 900123'); ok(`the database fails once while ${what}: late words are kept`, fault === null && /900123"$/.test(lead(c).summary), [String(fault), lead(c)]); }
// The lead is brought up to date after the reply has gone: what is written before that is done must stay too
mode = 'scripted'; { const g = gate(); c = start(); await say(c, 'hello', 'hi', 'a new website for my shop'); for (let i = 0; i < 4; i++) await say(c, 'why?'); await say(c, c.me, 'by March'); slow = { re: /UPDATE leads SET/, p: g.p }; await post(c, '900'); await tick(); const held = !slow; await post(c, 'call me after 5'); await tick(); g.open(); await settle(); L = lead(c);
  ok('written before a scripted lead has its last answer, it is kept, and so is the answer', held && rowsOf(c) === 10 && L.budget === '900' && /900.* After the chat ended they wrote: "call me after 5"$/.test(L.summary), [held, rowsOf(c), L]); } mode = 'ai';
for (const [what, m] of [['adding', /UPDATE leads SET summary/], ['looking for the lead of', /SELECT id, email FROM leads/]]) { const g = gate(); c = start(); await say(c, `${c.me} ${SITE}`); for (let i = 2; i < 10; i++) await say(c, `point ${i}`); slow = { re: m, p: g.p }; await post(c, 'about 1500 pounds'); await tick(); const held = !slow; await post(c, 'call me after 5'); await tick(); g.open(); await settle(); L = lead(c);
  ok(`written while ${what} the last message is slow, it is kept, and so is that message`, held && L.budget === 'about 1500 pounds' && /^Wants: .*1500 pounds After the chat ended they wrote: "call me after 5"/.test(L.summary), [held, L]); }
{ const g = [gate(), gate()]; c = start({ gates: { 9: g[0], 10: g[1] } }); await say(c, `${c.me} ${SITE}`); for (let i = 2; i < 9; i++) await say(c, `point ${i}`); await post(c, 'by March'); await tick(); await post(c, 'about 1500 pounds'); await tick(); await post(c, 'call me after 5'); await tick(); g[1].open(); await tick(); g[0].open(); await settle(); L = lead(c);
  ok('and so it is when the last two reads end in the wrong order', L.budget === 'about 1500 pounds' && /March.* After the chat ended they wrote: "call me after 5"$/.test(L.summary), L); }
{ const w = gate(), r = gate(); c = start({ gates: { 10: r } }); await say(c, `${c.me} ${SITE}`); for (let i = 2; i < 10; i++) await say(c, `point ${i}`); slow = { re: /UPDATE leads SET summary/, p: w.p }; await post(c, 'about 1500 pounds'); await tick(); await post(c, 'call me after 5'); await tick(); w.open(); await tick(); await post(c, 'or on Sunday'); await tick(); r.open(); await settle(); L = lead(c);
  ok('and when it is written on both sides of the last message', L.budget === 'about 1500 pounds' && /^Wants: .*1500 pounds After the chat ended they wrote: "call me after 5".* After the chat ended they wrote: "or on Sunday"$/.test(L.summary), L); }
// Nothing may be added where there is no lead of this chat, or where it was deleted
c = start({ brain: (m) => (/casino/.test(m) ? '[spam]\nNo.' : 'Noted.') }); await say(c, `${c.me} ${SITE}`, 'casino casino'); { const had = lead(c).summary; await say(c, 'more casino'); ok('nothing from a chat closed as spam', lead(c).summary === had, lead(c)); }
{ const ip = '203.0.113.9'; for (let i = 0; i < 3; i++) { seq++; c = start({ ip }); await say(c, c.me); } seq++; c = start({ ip }); await say(c, c.me); await fill(c); const all = db.prepare('SELECT COUNT(*) AS n, SUM(length(summary)) AS s FROM leads').get(), t = (await post(c, 'my budget is £5,000')).response; await settle(); const now = db.prepare('SELECT COUNT(*) AS n, SUM(length(summary)) AS s FROM leads').get();
  ok('a chat with no lead gets none, changes no other lead, and is told the same', lead(c).none === 0 && t === DETAILS && !told.length && all.n === now.n && all.s === now.s, [t, all, now]); }
c = start(); await say(c, `${c.me} ${SITE}`); await fill(c); db.prepare('DELETE FROM leads WHERE session_id = ?').run(c.id); await say(c, 'my budget is £5,000'); ok('a lead that was deleted stays deleted', lead(c).none === 0, lead(c));

// ─── The visitor leaves before the reply ──────────────────────────────────────
// Cloudflare stops a request whose visitor has gone, except for what was given to waitUntil. So nothing here waits for the
// reply itself: only what was given to waitUntil counts.
for (const [what, said] of [['the bot answers', 'Noted.'], ['no model answers', '']]) { const g = gate(); let asked = 0; c = start({ hold: () => g.p, brain: () => { asked++; return said; } }); const typed = `${c.me} ${SITE}`, left = waits.length;
  const gone = post(c, typed), at = waits.length - left; await tick(); g.open(); await settle();
  const rows = db.prepare('SELECT * FROM chat_logs WHERE user_message = ?').all(typed), leads = db.prepare('SELECT * FROM leads WHERE email = ?').all(c.me.split(', ')[1]), n = asked;
  ok(`a visitor who leaves while ${what} loses nothing: message and lead are saved once`, rows.length === 1 && leads.length === 1 && told.length === 1, [rows, leads, told]);
  if (said) ok('the request is kept from its first moment, and the model is asked once', at === 1 && n === 1, [at, n]);
  await gone; await settle(); }

// ─── Reads that fail ──────────────────────────────────────────────────────────
c = start({ gates: { 1: gate() } }); await post(c, `${c.me} ${SITE}`); await tick(); waits = []; ok('a first read that is cut off costs no lead', /website/.test(lead(c).summary), lead(c));
{ const real = globalThis.setTimeout; c = start({ gates: { 1: gate() } }); globalThis.setTimeout = (f, ms, ...a) => real(f, ms === 15000 ? 1 : ms, ...a); await post(c, `${c.me} ${SITE}`); const done = await Promise.race([settle().then(() => true), new Promise((r) => real(() => r(false), 500))]); globalThis.setTimeout = real; waits = []; ok('a read that never answers is given up after 15 seconds', done && /website/.test(lead(c).summary), [done, lead(c)]); }
c = start({ reader: (n, t) => (n === 4 || n === 5 ? null : perfect(t)) }); await say(c, c.me, SITE, 'next month', 'about 500 pounds'); L = lead(c);
ok("when the reader fails, the visitor's words are added to the AI's summary", L.summary === `Wants: ${SITE}; when: next month; budget: - They then wrote: "about 500 pounds"` && L.name === 'Kim' && L.service === SITE, L);
await say(c, 'with a shop'); ok('and the next words too', /"about 500 pounds" They then wrote: "with a shop"$/.test(lead(c).summary), lead(c));
await say(c, 'thanks'); L = lead(c); ok('and the next read that works puts it all in order', L.budget === 'about 500 pounds' && !/then wrote/.test(L.summary), L);
c = start({ brain: (m) => (/500/.test(m) ? '' : 'Noted.') }); await say(c, c.me, SITE, 'next month', 'about 500 pounds'); ok('the same when no model answers the visitor', /They then wrote: "about 500 pounds"$/.test(lead(c).summary), lead(c));
c = start({ reader: (n, t) => (n > 1 ? null : { ...perfect(t), summary: 'x'.repeat(700) }) }); const long = (k) => 'y'.repeat(480) + ` budget ${k}`; await say(c, c.me, long(1), long(2)); ok('long messages are added whole', lead(c).summary.startsWith('x'.repeat(600)) && /budget 1"/.test(lead(c).summary) && /budget 2"$/.test(lead(c).summary), lead(c).summary.length);
  await say(c, long(3), long(4), long(5), long(6), long(7), long(8)); ok('and every one of them', [1, 2, 3, 4, 5, 6, 7, 8].every((n) => lead(c).summary.includes(`budget ${n}"`)) && lead(c).summary.startsWith('x'.repeat(600)), lead(c).summary.length);
c = start({ reader: () => null }); await say(c, long(0), c.me, ...[1, 2, 3, 4, 5].map(long)); L = lead(c); ok('the same before any model has read the chat', L.summary.startsWith("In the visitor's words: yyy") && [0, 1, 2, 3, 4, 5].every((n) => L.summary.includes(`budget ${n}`)), L.summary.length);
c = start({ reader: (n, t) => (n === 2 ? null : perfect(t)), brain: (m) => (/still/.test(m) ? '' : 'Noted.') }); await say(c, c.me, 'are you still there?', 'are you still there?'); ok('the same words are not added twice', lead(c).summary.split('still there').length === 2, lead(c));
// A chat that goes on for more than 6 hours: the bot, and the model that reads for the lead, no longer see how it began
c = start(SAYS({ 1: { need: 'A site', budget: '900' }, 2: {} })); await say(c, `${c.me} a site, 900`); db.prepare('UPDATE chat_logs SET timestamp = timestamp - 25200000, received_at = received_at - 25200000 WHERE session_id = ?').run(c.id); db.prepare("INSERT INTO chat_logs (client_id, user_message, bot_response, timestamp, session_id, received_at) VALUES ('default', ?, 'Noted.', ?, ?, ?)").run(c.me, Date.now() - 3600000, c.id, Date.now() - 3600000);
await say(c, 'thanks'); ok('a summary of the whole chat is not replaced by one of its end', lead(c).summary === 'Read 1. They then wrote: "thanks"' && lead(c).budget === '900', lead(c));

// The database fails once
for (const [what, re] of [['looking for the lead', /SELECT id, email FROM leads/], ['adding the words', /-length\(\?\)\) = \? THEN summary ELSE/], ['reading the chat', /ORDER BY id DESC LIMIT/], ['saving the details', /details_at = MAX/]]) { c = start(); await say(c, c.me, SITE); if (what === 'reading the chat') hold = () => { fault = re; }; else fault = re; await say(c, '£500'); ok(`the database fails once while ${what}: the budget is saved`, fault === null && lead(c).budget === '£500', [String(fault), lead(c)]); }
c = start(); fault = /SELECT id, email FROM leads/; await say(c, c.me); ok('and once on the message with the email: the lead is saved, and announced once', lead(c).email === c.me.split(', ')[1] && told.length === 1, lead(c));

// ─── When nothing is read or saved ────────────────────────────────────────────
{ const ip = '203.0.113.7'; for (let i = 0; i < 3; i++) { seq++; c = start({ ip }); await say(c, c.me); } seq++; c = start({ ip }); await say(c, c.me, SITE, 'next month', 'about 500 pounds', 'and a blog'); ok('no AI reads a chat whose lead was not saved', lead(c).none === 0 && reads === 0, [lead(c), reads]); }
{ const ip = '203.0.113.8'; for (let i = 0; i < 3; i++) { seq++; c = start({ ip }); await say(c, c.me); } seq++; c = start({ ip, brain: (m) => (/brother/.test(m) ? '' : 'Noted.') }); await say(c, c.me); db.exec('UPDATE leads SET timestamp = timestamp - 7200000'); await say(c, 'my brother rob@hill.org pays for it'); ok('somebody named while no model answers is not the lead of a chat whose own was not saved', lead(c).none === 0 && !told.length, lead(c)); }
{ const g = gate(); c = start({ hold: (m) => (/500/.test(m) ? g.p : null) }); await say(c, c.me, SITE); reads = 0; const a = post(c, 'about 500 pounds'); await tick(); db.prepare('DELETE FROM chat_logs WHERE session_id = ?').run(c.id); g.open(); await a; await settle(); ok('no AI reads a chat that was deleted', reads === 0, reads); }
c = start(); await say(c, 'hello', SITE, 'next month'); ok('nor one with no email in it', reads === 0, reads);
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'about 500 pounds'); await tick(); db.prepare('DELETE FROM leads WHERE session_id = ?').run(c.id); g.open(); await settle(); ok('a lead deleted during a read stays deleted', lead(c).none === 0, lead(c)); }
{ const g = gate(); c = start({ gates: { 3: g } }); await say(c, c.me, SITE); await post(c, 'about 500 pounds'); await tick(); db.prepare('DELETE FROM chat_logs WHERE session_id = ?').run(c.id); g.open(); await settle(); ok('nothing from a chat deleted during a read is added to its lead', lead(c).budget === 'Not yet specified', lead(c)); }
