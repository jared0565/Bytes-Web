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
const kv = new Map([['client:acme', JSON.stringify({ companyName: 'Acme Dental', bookingUrl: 'https://cal.com/acme', alertEmail: 'owner@acme.com', draftModel: '', readModel: '' })], ['mail:acme', JSON.stringify({ provider: 'resend', fromEmail: 'hi@acme.com', fromName: 'Acme', apiKey: 're_x' })]]);
const llmCalls = [];
const LLM = { complete: async (a) => { llmCalls.push(a); if (/extract facts/.test(a.system)) return { text: '{"need":"New clinic website with booking","goals":"More bookings","budget":"£4,000","timeline":"By March","wants_call":false,"contact":"email"}' }; if (/Rewrite this email/.test(a.prompt)) return { text: 'Hi Priya,\n\nThanks!\n\n1. What do you need?\n2. Goals?\n3. Budget?\n4. Timeline?\n\nBest,\nThe Acme Dental team' }; return { text: '{"next_best_action":"Call Priya today","emails":[{"subject":"Your clinic site","body":"Hi Priya, here is the plan... https://cal.com/acme"},{"subject":"b","body":"nudge"},{"subject":"c","body":"final"}]}' }; } };
const sent = []; let mxOk = true;
globalThis.fetch = async (u, o = {}) => { u = String(u);
  if (u.includes('dns-query')) return new Response(JSON.stringify({ Answer: mxOk ? [{ data: '10 route1.mx.cloudflare.net.' }] : [] }));
  if (u.includes('api.resend.com')) { sent.push(JSON.parse(o.body)); return new Response('{"id":"x"}'); }
  return new Response('{}'); };
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', REPLY_DOMAIN: 'reply.bytesfx.com', LLM, ADMIN_EMAILS: 'boss@bytesfx.com', OAUTH_TOKENS: { get: async k => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) }, CLIENT_SETTINGS: { get: async k => kv.get(k) ?? null } };
const waits = []; const ctx = { waitUntil: p => waits.push(p) };
const settle = async () => { while (waits.length) await waits.shift(); };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
// 1. verify
const PROPOSAL_AI = 'Hi Priya,\n\nWhat you need\nA clinic website with booking.\n\nWhat we\'ll do\nDesign and build the site with online booking.\n\nTimeline\nStart [START DATE], live by March.\n\nInvestment\n[PRICE]\n\nNext step\nReply YES to go ahead, or tell us what to change.\n\nThe Acme Dental team';
const llm0 = LLM.complete; LLM.complete = async (a) => /proposal/i.test(a.system) ? (llmCalls.push(a), { text: PROPOSAL_AI }) : llm0(a);
let r = await mod.__app.fetch(new Request('http://x/api/verify-email', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=tok-1' }), env, ctx); await settle();
const q = sent.find(e => e.to[0] === 'priya@clinic.com');
ok('questions email offers email or call', q && /keep everything by email/.test(q.text) && q.text.includes('https://cal.com/acme'), q?.text.slice(-200));
const raw = `From: Priya <priya@clinic.com>\r\nTo: ${q.reply_to}\r\nSubject: Re: x\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nWe need a clinic site with booking, about £4,000, by March. Email is easiest for me, no need for a call.\r\n`;
sent.length = 0;
await mod.default.email({ to: q.reply_to, from: 'priya@clinic.com', raw: new Response(raw).body, setReject: () => {} }, env, ctx);
let lead = db.prepare('select * from leads where id=1').get();
let prop = JSON.parse(lead.proposal || 'null');
ok('email-first: proposal drafted, not sent', prop?.status === 'draft' && prop.ai && prop.body.includes('[PRICE]') && !sent.some(e => e.to[0] === 'priya@clinic.com'));
ok('booking link offered as optional in proposal', prop.body.includes('Prefer to talk it through? Book a time here: https://cal.com/acme'));
ok('no closing sequence for email-first', db.prepare('select count(*) n from email_sequences where lead_id=1').get().n === 0);
ok('owner told to review proposal', sent.some(e => e.to[0] === 'owner@acme.com' && /Review it on the Leads page/.test(e.html) && /Prefers: email/.test(e.html)));
const tok = await mod.signJWT({ role: 'client', clientId: 'acme' }, 'x');
const call = async (m, path, body) => { const r = await mod.__app.fetch(new Request('http://x' + path, { method: m, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), env, ctx); return [r.status, await r.json()]; };
let [st, j] = await call('POST', '/api/leads/1/proposal', { action: 'send', body: prop.body });
ok('send blocked while [blanks] remain', st === 400 && /\[START DATE\]|\[PRICE\]/.test(j.error), j.error);
const edited = prop.body.replace('[START DATE]', '1 Nov').replace('[PRICE]', '£3,800 (half upfront)');
[st, j] = await call('POST', '/api/leads/1/proposal', { action: 'save', body: edited });
ok('edits saved as draft', st === 200 && j.proposal.status === 'draft' && JSON.parse(db.prepare('select proposal from leads where id=1').get().proposal).body.includes('£3,800'));
sent.length = 0;
[st, j] = await call('POST', '/api/leads/1/proposal', { action: 'send', body: edited });
const ps = sent.find(e => e.to[0] === 'priya@clinic.com');
ok('human-sent proposal goes in thread', st === 200 && ps && /^Re: /.test(ps.subject) && ps.text.includes('£3,800') && !ps.headers['List-Unsubscribe']);
lead = db.prepare('select * from leads where id=1').get();
ok('stage opportunity + nudge scheduled', lead.pipeline_stage === 'opportunity' && db.prepare("select count(*) n from lead_messages where kind='proposal_nudge' and status='scheduled'").get().n === 1);
[st, j] = await call('POST', '/api/leads/1/proposal', { action: 'save', body: edited });
ok('sent proposal is locked', st === 409);
const [, msgs] = await call('GET', '/api/leads/1/messages');
ok('thread API returns proposal', msgs.proposal?.status === 'sent' && msgs.messages.some(m => m.kind === 'proposal'));
// nudge after silence
db.exec("update lead_messages set scheduled_for=0 where kind='proposal_nudge'"); sent.length = 0;
await mod.default.scheduled({ scheduledTime: Date.now() + 180000 }, env, ctx); await settle();
const nudge = sent.find(e => e.to[0] === 'priya@clinic.com');
ok('nudge sent once in thread', nudge && /reply YES/.test(nudge.text) && nudge.headers['List-Unsubscribe']);
// acceptance
sent.length = 0;
await mod.default.email({ to: q.reply_to, from: 'priya@clinic.com', raw: new Response(`From: priya@clinic.com\r\nTo: ${q.reply_to}\r\nSubject: Re: x\r\n\r\nYes, let's go ahead!\r\n\r\nOn Tue, Acme wrote:\r\n> Investment\r\n`).body, setReject: () => {} }, env, ctx);
prop = JSON.parse(db.prepare('select proposal from leads where id=1').get().proposal);
ok('yes flagged as accepted + owner alerted', prop.acceptedAt && sent.some(e => e.to[0] === 'owner@acme.com' && /said yes to your proposal/.test(e.subject)));
// call-preferring lead keeps the old path
db.exec(`INSERT INTO leads (id, client_id, name, email, is_verified, verification_token, pipeline_stage, timestamp) VALUES (2,'acme','Tom','tom@x.com',0,'tok-2','lead',${Date.now()})`);
LLM.complete = async (a) => /extract facts/.test(a.system) ? { text: '{"need":"Logo","wants_call":true,"contact":"call"}' } : llm0(a);
await mod.__app.fetch(new Request('http://x/api/verify-email', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=tok-2' }), env, ctx); await settle();
const t2 = db.prepare('select thread_token from leads where id=2').get().thread_token;
await mod.default.email({ to: `reply+${t2}@reply.bytesfx.com`, from: 'tom@x.com', raw: new Response('From: tom@x.com\r\nSubject: Re\r\n\r\nA logo. Can we jump on a call?\r\n').body, setReject: () => {} }, env, ctx);
ok('call-preferring lead: asked for missing details first (no closing emails)', !db.prepare('select proposal from leads where id=2').get().proposal && db.prepare('select count(*) n from email_sequences where lead_id=2').get().n === 0 && db.prepare("select count(*) n from lead_messages where lead_id=2 and kind='details'").get().n === 1);
ok('a proposal is counted for its own client', llmCalls.some(c => /proposal/i.test(c.system)) && llmCalls.every(c => c.clientId === 'acme'), llmCalls.map(c => c.clientId).join());
// ── AI writes proposals on a trial and on paid plans. On the Free plan a draft is the saved template, with no AI asked ──
LLM.complete = async (a) => /proposal/i.test(a.system) ? (llmCalls.push(a), { text: PROPOSAL_AI }) : llm0(a);
const soon = Date.now() + 864e5, past = Date.now() - 864e5;
db.exec(`INSERT INTO crm_settings (client_id, default_campaign_mode, auto_approve_campaigns, plan, trial_started_at, trial_ends_at) VALUES ('free','ai',1,'free',0,0), ('trial','ai',1,'free',${past},${soon}), ('ended','ai',1,'free',${past - 1},${past}), ('start','ai',1,'starter',0,0), ('default','ai',1,'free',0,0)`);
const COMPANIES = { free: 'Free Co', trial: 'Trial Co', ended: 'Ended Co', start: 'Start Co', default: 'BytesFX' };
Object.entries(COMPANIES).forEach(([id, companyName], i) => {
  kv.set(`client:${id}`, JSON.stringify({ companyName, alertEmail: `owner@${id}.com`, bookingUrl: 'https://cal.com/x', howWeWork: 'Weekly updates.' })); kv.set(`mail:${id}`, kv.get('mail:acme'));
  db.prepare("INSERT INTO leads (id, client_id, name, email, service, is_verified, pipeline_stage, timestamp) VALUES (?, ?, 'Sam Hill', ?, 'Logo', 1, 'lead', ?)").run(10 + i, id, `sam@${id}.org`, Date.now());
});
const idOf = (client) => 10 + Object.keys(COMPANIES).indexOf(client), asked = () => llmCalls.filter(c => /proposal/i.test(c.system)).length;
const draftAs = async (client, who = { role: 'client', clientId: client }) => {
  const before = asked(), res = await mod.__app.fetch(new Request(`http://x/api/leads/${idOf(client)}/proposal`, { method: 'POST', headers: { Authorization: `Bearer ${await mod.signJWT(who, 'x')}`, 'Content-Type': 'application/json' }, body: '{"action":"draft"}' }), env, ctx);
  return { st: res.status, p: (await res.json()).proposal || {}, asked: asked() - before };
};
for (const client of ['free', 'ended']) {
  const d = await draftAs(client);
  ok(`${client}: the template, and no AI is asked`, d.st === 200 && d.asked === 0 && d.p.ai === false && d.p.status === 'draft' && d.p.body.startsWith('Hi Sam,') && d.p.body.includes('[PRICE]') && d.p.body.includes('Weekly updates.') && d.p.body.includes('https://cal.com/x'), JSON.stringify(d));
}
for (const client of ['trial', 'start']) { const d = await draftAs(client); ok(`${client}: AI writes it`, d.asked === 1 && d.p.ai === true, JSON.stringify(d)); }
{ const admin = { role: 'admin', clientId: 'agency_demo' }, own = await draftAs('default', admin), theirs = await draftAs('free', admin);
  ok("BytesFX's own leads are on no plan", own.asked === 1 && own.p.ai === true, JSON.stringify(own));
  ok("a Free client's lead gets the template from BytesFX too", theirs.asked === 0 && theirs.p.ai === false, JSON.stringify(theirs)); }
{ const real = env.DB.prepare; env.DB.prepare = (sql) => { if (/SELECT plan, trial_started_at/.test(sql) && new Error().stack.includes('aiProposals')) throw new Error('down'); return real(sql); };
  const d = await draftAs('start'); env.DB.prepare = real; ok('a plan that cannot be read costs the AI, not the draft', d.st === 200 && d.asked === 0 && d.p.status === 'draft', JSON.stringify(d)); }
// The two drafts nobody presses a button for
for (const [client, ai] of [['free', false], ['start', true]]) {
  const id = idOf(client); const thread = client.repeat(5).slice(0, 15); db.prepare('UPDATE leads SET proposal = NULL, thread_token = ? WHERE id = ?').run(thread, id); LLM.complete = async (a) => /proposal/i.test(a.system) ? (llmCalls.push(a), { text: PROPOSAL_AI }) : llm0(a);
  let before = asked(); sent.length = 0;
  await mod.default.email({ to: `reply+${thread}@reply.bytesfx.com`, from: `sam@${client}.org`, raw: new Response(`From: sam@${client}.org\r\nSubject: Re\r\n\r\nA clinic site, more bookings, £4,000, by March. By email please.\r\n`).body, setReject: () => {} }, env, ctx); await settle();
  let q2 = JSON.parse(db.prepare('SELECT proposal FROM leads WHERE id = ?').get(id).proposal || '{}');
  ok(`${client}, after a reply: ${ai ? 'AI' : 'the template'}, and the owner is told`, q2.status === 'draft' && q2.ai === ai && asked() - before === (ai ? 1 : 0) && sent.some(e => e.to[0] === `owner@${client}.com`), JSON.stringify(q2));
  db.prepare('UPDATE leads SET proposal = NULL, replied_at = NULL, last_reply_at = NULL WHERE id = ?').run(id); db.prepare("DELETE FROM lead_messages WHERE lead_id = ?").run(id);
  db.prepare("INSERT INTO lead_messages (lead_id, client_id, direction, kind, status, scheduled_for, ts) VALUES (?, ?, 'task', 'details_timeout', 'scheduled', 1, 1)").run(id, client);
  before = asked(); await mod.default.scheduled({ scheduledTime: Date.parse('2026-12-25T10:08:00Z') }, env, ctx); await settle();
  q2 = JSON.parse(db.prepare('SELECT proposal FROM leads WHERE id = ?').get(id).proposal || '{}');
  ok(`${client}, when they don't answer: ${ai ? 'AI' : 'the template'}`, q2.status === 'draft' && q2.ai === ai && asked() - before === (ai ? 1 : 0), JSON.stringify(q2));
}
