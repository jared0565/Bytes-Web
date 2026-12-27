// Leads over the Free plan's limits: kept in locked_leads, out of everything that reads leads, until the plan has no limit.
// The client is told how many there are. The chat worker saves such a lead again on every later message, so it runs here too.
import { createHmac } from 'node:crypto';
import { ok, world, setClock, pass, HOUR } from './world.mjs';
const DAY = 24 * HOUR, ANN = 'ann@clinic.org', NEED = 'I need implants please, for my teeth', ME = 'Ann Lee, ann@clinic.org';
const admin = { role: 'admin', clientId: 'agency_demo' }, OWNER = 'owner.signin@acme.com';

// Acme on the Free plan with `n` leads already: five days old, or from today
async function free(n = 50, { today = false, mode = 'scripted' } = {}) {
  const w = await world(mode);
  w.db.exec("UPDATE crm_settings SET plan = 'free' WHERE client_id = 'acme'");
  w.db.prepare("INSERT INTO users (id, email, name, provider, social_id, created_at) VALUES (5, ?, 'Owner', 'google', 'g5', 1)").run(OWNER);
  await w.env.OAUTH_TOKENS.put(`email_client:${OWNER}`, 'acme');
  await w.env.OAUTH_TOKENS.put('mail:default', JSON.stringify({ provider: 'resend', fromEmail: 'team@bytesfx.com', fromName: 'BytesFX', apiKey: 're_x' }));
  for (let i = 1; i <= n; i++) w.lead(i, { email: `old${i}@farm.org`, timestamp: Date.now() - (today ? 0 : 5 * DAY) });
  w.locked = () => w.q('SELECT * FROM locked_leads ORDER BY id');
  w.open = (n0 = n) => w.q('SELECT * FROM leads WHERE id > ? ORDER BY id', n0);
  w.plan = (p) => w.db.prepare("UPDATE crm_settings SET plan = ? WHERE client_id = 'acme'").run(p);
  w.told = () => w.sent.filter(m => m.to === OWNER);
  w.hourly = async () => { await w.crm.default.scheduled({ scheduledTime: Date.parse('2026-12-25T10:07:00Z') }, w.env, w.ctx); await w.settle(); };
  w.enquire = async (who = ME, more = {}) => { const c = {}; await w.say(c, NEED, more); await w.say(c, who, more); await w.settle(); return c; };
  w.count = async (who) => (await w.api('GET', '/api/leads/locked', undefined, who)).body;
  w.hook = async (name, data) => { const body = JSON.stringify(data), ts = Date.now(), sig = createHmac('sha256', 'shared').update(`${ts}.${body}`).digest('hex');
    const r = await w.crm.default.fetch(new Request(`http://x/api/webhooks/${name}`, { method: 'POST', headers: { 'X-Bytes-Timestamp': String(ts), 'X-Bytes-Signature': sig }, body }), w.env, w.ctx); await w.settle(); return { status: r.status, body: await r.json() }; };
  return w;
}

// ── Kept, not deleted, and nowhere a lead shows ──
for (const mode of ['scripted', 'ai']) {
  const w = await free(50, { mode }), c = await w.enquire(), [l] = w.locked();
  ok(`${mode}: the 51st lead is kept, locked`, w.locked().length === 1 && l.email === ANN && l.client_id === 'acme' && l.session_id === c.id && !w.open().length, w.locked());
  ok(`${mode}: the visitor gets no confirmation email`, w.mails(ANN) === 0, w.sent);
  const list = await w.api('GET', '/api/leads'), csv = JSON.stringify([list.body, (await w.api('GET', '/api/analytics?days=30')).body, (await w.api('GET', '/api/leads', undefined, admin)).body]);
  ok(`${mode}: no list and no count holds it`, list.body.length === 50 && !csv.includes(ANN), csv.length);
  ok(`${mode}: the client is told how many`, (await w.count()).count === 1, await w.count());
  const chat = w.q('SELECT user_message FROM chat_logs WHERE session_id = ?', c.id);
  ok(`${mode}: the chat stays in Chat Logs`, chat.length === 2 && chat[1].user_message === ME, chat);
}
{
  const w = await free(10, { today: true }); await w.enquire();
  ok('the 11th lead of a day is locked', w.locked().length === 1 && !w.open().length, w.locked());
  const w9 = await free(9, { today: true }); await w9.enquire();
  ok('the 10th is not', w9.open().length === 1 && w9.mails(ANN) === 1 && (await w9.count()).count === 0, w9.open());
  const w49 = await free(49); await w49.enquire();
  ok('nor is the 50th in total', w49.open().length === 1 && w49.mails(ANN) === 1, w49.open());
  const pro = await free(50); pro.plan('starter'); await pro.enquire();
  ok('a plan without limits locks nothing', pro.open().length === 1 && (await pro.count()).count === 0, pro.open());
  const f = await free(50); const other = {}; await f.say(other, NEED, { client: 'other' }); await f.say(other, ME, { client: 'other' }); await f.settle();
  ok("another client's leads don't count, and theirs is saved", f.q("SELECT 1 FROM leads WHERE client_id = 'other'").length === 1 && (await f.count({ role: 'client', clientId: 'other' })).count === 0);
}
// ── The chat goes on ──
{
  const w = await free(), c = await w.enquire(), first = w.locked()[0];
  pass(60e3); await w.say(c, 'next month would suit'); await w.say(c, 'about 500 pounds'); await w.settle();
  const [l] = w.locked();
  ok('later answers go into the same locked lead', w.locked().length === 1 && l.budget.includes('500') && /next month/.test(l.summary) && l.name === 'Ann Lee', l);
  ok('it keeps the time it came in', l.timestamp === first.timestamp, [l.timestamp, first.timestamp]);
  ok('and nothing is left in the leads', !w.open().length, w.open());
  // The chat server can know less later (a fault, a chat too long to read back): what is known is never lost
  w.db.prepare("INSERT INTO leads (id, client_id, name, email, service, budget, summary, timestamp, session_id) VALUES (900, 'acme', 'Visitor', ?, 'Not yet specified', 'Not yet specified', '', ?, ?)").run(ANN, Date.now(), c.id);
  const r = await w.hook('new-lead', { leadId: 900 }), [k] = w.locked();
  ok('an emptier copy replaces nothing that is known', r.status === 200 && r.body.locked === true && k.name === 'Ann Lee' && k.budget === l.budget && k.service === l.service && k.summary === l.summary && !w.open().length, [r, k]);
}
{
  const w = await free(10, { today: true }); setClock('2026-12-25T23:58:00Z'); const c = await w.enquire();
  ok('locked today', w.locked().length === 1);
  setClock('2026-12-26T00:00:30Z'); await w.say(c, 'next month would suit'); await w.settle();
  ok('the same chat after midnight fits the new day: a normal lead, and the locked copy goes', w.open().length === 1 && !w.locked().length && w.mails(ANN) === 1, [w.open(), w.locked()]);
}
{
  const w = await free(); await w.enquire(); await w.enquire(ME, { ip: '9.9.9.9' });
  ok('the same address in a second chat is not counted twice', w.locked().length === 1 && !w.open().length, w.locked());
  for (let i = 0; i < 6; i++) await w.enquire(`Bo, bo${i}@farm.net`, { ip: '7.7.7.7' });
  ok('one visitor can lock three an hour, as with normal leads', w.locked().length === 4 && !w.open().length, w.locked().map(l => l.email));
}
{
  const w = await free(); for (let i = 0; i < 5; i++) { const c = {}; await w.say(c, `I need implants, Bo, bo${i}@farm.net`, { ip: '7.7.7.7' }); await w.settle(); }
  ok('the three an hour hold for an address in the very first message too', w.locked().length === 3 && !w.open().length, w.locked().length);
}
// ── A fault ──
{
  const w = await free(); w.faults.push({ re: /INSERT INTO locked_leads/, times: 1 }); await w.enquire();
  ok('when it cannot be locked it is not deleted either', w.open().length === 1 && !w.locked().length, [w.open(), w.locked()]);
}
// ── Opening ──
{
  const w = await free(), c = await w.enquire(); await w.say(c, 'next month'); await w.say(c, '£25,000'); await w.settle(); const [k] = w.locked(); w.sent.length = 0;
  await w.hourly(); ok('it stays locked on the Free plan', w.locked().length === 1 && !w.open().length);
  w.plan('starter');
  const list = (await w.api('GET', '/api/leads')).body, l = list.find(x => x.email === ANN);
  ok('on a paid plan the Leads page opens it at once', list.length === 51 && l && !w.locked().length && l.name === 'Ann Lee' && l.timestamp === k.timestamp && l.session_id === c.id && l.budget === k.budget && l.summary === k.summary, [list.length, l]);
  ok('a high budget opens in Priority', l?.pipeline_stage === 'priority', l?.pipeline_stage);
  ok('opened leads get no automatic email', !w.sent.length && !l?.verification_token, w.sent);
  await w.hourly(); pass(3 * DAY); await w.hourly();
  ok('nor later', w.mails(ANN) === 0, w.sent);
  ok('nothing is said to be locked any more', (await w.count()).count === 0);
  await w.say(c, 'thanks'); await w.settle(); ok('the chat going on makes no second lead', w.open().length === 1, w.open());
}
{
  const w = await free(); await w.enquire(); w.plan('pro'); await w.hourly();
  ok('the hourly job opens them too', w.open().length === 1 && !w.locked().length, w.open());
  const b = await free(); await b.enquire(); b.plan('pro'); await Promise.all([b.api('GET', '/api/leads'), b.api('GET', '/api/leads'), b.hourly()]);
  ok('opened twice at once, it is one lead', b.open().length === 1 && !b.locked().length, b.open());
  const d = await free(), c = await d.enquire(); d.plan('pro');
  await d.say(c, 'next month'); await d.settle(); await d.api('GET', '/api/leads');
  ok('a plan bought during the chat: one lead, with what was said', d.open().length === 1 && !d.locked().length && /next month/.test(d.open()[0].summary), [d.open(), d.locked()]);
  const s = await free(), sc = await s.enquire(); s.lead(800, { email: ANN, session_id: sc.id, timestamp: Date.now() }); s.plan('pro'); await s.api('GET', '/api/leads');
  ok('a chat that has a normal lead already gets no second one', s.open().length === 1 && s.open()[0].id === 800 && !s.locked().length, s.open());
  const e = await free(); await e.enquire(); e.plan('pro'); e.faults.push({ re: /INSERT INTO leads .*locked_leads/s, times: 1 });
  const r = await e.api('GET', '/api/leads');
  ok('a fault while opening costs neither the list nor the lead', r.status === 200 && r.body.length === 50 && e.locked().length === 1, [r.status, e.locked()]);
  await e.api('GET', '/api/leads'); ok('and the next look opens it', e.open().length === 1 && !e.locked().length);
  const a = await free(); await a.enquire(); await a.api('GET', '/api/leads', undefined, admin);
  ok("BytesFX looking at the leads doesn't open a Free client's", a.locked().length === 1 && !a.open().length);
}
// ── The same person has a normal lead by the time theirs opens ──
{
  const w = await free(), c = await w.enquire(); await w.say(c, 'next month would suit'); await w.settle(); w.plan('pro'); await w.enquire(ME, { ip: '9.9.9.9' }); w.sent.length = 0;
  const before = w.open(), list = (await w.api('GET', '/api/leads')).body.filter(l => l.email === ANN), [l] = list;
  ok('one lead for one address, not two', before.length === 1 && list.length === 1 && l.id === before[0].id && !w.locked().length, list);
  ok('what the locked one held is in it, after its own words', l.summary.startsWith(before[0].summary) && /Earlier enquiry \(25 Dec 2026\): .*next month/.test(l.summary), l.summary);
  await Promise.all([w.api('GET', '/api/leads'), w.hourly()]); ok('and is added once', w.open()[0].summary === l.summary);
  const x = await free(); await x.enquire(); x.lead(900, { email: ANN.toUpperCase(), timestamp: Date.now() - 31 * DAY }); x.plan('pro'); await x.api('GET', '/api/leads');
  ok('an enquiry more than 30 days apart stays one of its own', x.q('SELECT 1 FROM leads WHERE lower(email) = ?', ANN).length === 2 && !x.locked().length);
  const s = await free(); await s.enquire(); s.lead(900, { email: ANN, client_id: 'other' }); s.plan('pro'); await s.api('GET', '/api/leads');
  ok("another client's lead with the address is left alone", s.open().length === 2 && !s.one('SELECT summary FROM leads WHERE id = 900').summary, s.open());
}
// ── Asking an opened lead to confirm the address ──
{
  const w = await free(); await w.enquire(); w.plan('pro'); await w.api('GET', '/api/leads'); w.sent.length = 0; const id = w.open()[0].id, ask = (who) => w.api('POST', `/api/leads/${id}/confirm-email`, {}, who);
  ok('another client cannot', (await ask({ role: 'client', clientId: 'other' })).status === 404 && !w.sent.length);
  w.mailDown = true; let r = await ask(); w.mailDown = false;
  ok('a failed email is said to have failed, and can be sent again', r.status === 502 && !w.open()[0].verification_token, r); w.sent.length = 0;
  const both = await Promise.all([ask(), ask()]), [m] = w.sent;
  ok('the client can send the confirmation email, once', w.mails(ANN) === 1 && both.map(x => x.status).sort().join() === '200,409' && /confirm/i.test(m.subject), [both, w.sent]);
  const token = w.open()[0].verification_token; ok('its link is the lead\'s own', !!token && m.html.includes(token));
  await w.crm.default.fetch(new Request('http://x/api/verify-email', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `token=${token}` }), w.env, w.ctx); await w.settle();
  ok('and it confirms the address, which campaigns need', w.open()[0].is_verified === 1); w.sent.length = 0;
  ok('a confirmed address is not asked again', (await ask()).status === 409 && !w.sent.length);
  for (const [why, set] of [['unsubscribed', 'unsubscribed = 1'], ['closed', "outcome = 'lost'"]]) { w.db.exec(`UPDATE leads SET is_verified = 0, verification_token = NULL, unsubscribed = 0, outcome = NULL WHERE id = ${id}`); w.db.exec(`UPDATE leads SET ${set} WHERE id = ${id}`); ok(`nor is a lead who is ${why}`, (await ask()).status === 409 && !w.sent.length); }
  w.db.exec(`UPDATE leads SET outcome = NULL WHERE id = ${id}`); await w.env.OAUTH_TOKENS.delete('mail:acme'); r = await ask();
  ok('with no email sender the client is told so', r.status === 409 && /sender/i.test(r.body.error) && !w.open()[0].verification_token, r);
}
// ── Kept for 90 days ──
{
  const w = await free(); await w.enquire(); pass(89 * DAY); await w.hourly();
  ok('kept for 89 days', w.locked().length === 1); pass(2 * DAY); await w.hourly();
  ok('deleted after 90', !w.locked().length && !w.open().length);
  const p = await free(); await p.enquire(); p.plan('pro'); pass(91 * DAY); await p.hourly();
  ok('opened rather than deleted when the plan allows it', p.open().length === 1, p.open());
  const x = await free(); await x.enquire(); x.plan('pro'); pass(91 * DAY); x.faults.push({ re: /INSERT INTO leads .*locked_leads/s, times: 1 }); await x.hourly();
  ok('a fault while opening an old one does not cost it', x.locked().length === 1 && !x.open().length, [x.locked(), x.open()]); await x.hourly();
  ok('and the next hour opens it', x.open().length === 1 && !x.locked().length, x.open());
}
// ── Telling the client ──
{
  const w = await free(); await w.enquire(); const [m] = w.told();
  ok('the owner is emailed at their sign-in address, from BytesFX', w.told().length === 1 && /team@bytesfx\.com/.test(m.from), w.sent);
  ok('without a word about the visitor', !/ann|clinic|implant/i.test(m.subject + m.html), m.html);
  ok('with a link to the dashboard, the limits and the 90 days', /dashboard/.test(m.html) && /10/.test(m.html) && /50/.test(m.html) && /90 days/.test(m.html), m.html);
  await w.enquire('Bo, bo@farm.net', { ip: '7.7.7.7' }); pass(6 * DAY); await w.enquire('Cy, cy@farm.net', { ip: '8.8.8.8' });
  ok('at most once in 7 days', w.told().length === 1, w.told().length);
  pass(2 * DAY); await w.enquire('Di, di@farm.net', { ip: '8.8.8.9' });
  ok('again when more come after that', w.told().length === 2, w.told().length);
  const t = await free(); const cs = [{}, {}, {}]; for (const [i, c] of cs.entries()) await t.say(c, NEED, { ip: `3.3.3.${i}` });
  await Promise.all(cs.map((c, i) => t.say(c, `Al, al${i}@farm.net`, { ip: `3.3.3.${i}` }))); await t.settle();
  ok('three at the same moment send one email', t.locked().length === 3 && t.told().length === 1, [t.locked().length, t.told().length]);
  const d = await free(); d.mailDown = true; await d.enquire(); d.mailDown = false; d.sent.length = 0; await d.enquire('Bo, bo@farm.net', { ip: '7.7.7.7' });
  ok('an email that failed is tried again with the next one', d.told().length === 1, d.sent);
  const s = await free(); await s.enquire(); pass(8 * DAY); await s.enquire(ME, { ip: '9.9.9.9' });
  ok('no email about a lead that was not kept: the same address again', s.locked().length === 1 && s.told().length === 1, s.told().length);
  const g = await free(); await g.enquire(); await g.api('DELETE', `/api/leads/locked-${g.locked()[0].id}?chat=1`); await g.enquire('Bo, bo@farm.net', { ip: '7.7.7.7' });
  ok('deleting the locked lead does not bring the next email forward', g.locked().length === 1 && g.told().length === 1, g.told().length);
  const n = await free(); await n.env.OAUTH_TOKENS.delete(`email_client:${OWNER}`); n.db.exec('DELETE FROM users'); await n.enquire();
  ok('no owner found: locked all the same', n.locked().length === 1 && !n.sent.length, n.sent);
}
// ── Finding and deleting a person ──
{
  const w = await free(), c = await w.enquire(); await w.say(c, 'next month'); await w.settle();
  const f = (await w.api('POST', '/api/people/find', { email: ANN })).body, [l] = f.leads;
  ok('Find a person finds the locked lead', f.leads.length === 1 && l.locked === true && l.own && /^locked-\d+$/.test(l.id) && l.email === ANN && l.timestamp, f.leads);
  ok('and shows the client no more of it than the address', !l.name && !l.service && !l.summary && !JSON.stringify(f.leads).includes('mplants'), l);
  ok('the chat is named as the one that made it', f.chats.length === 1 && f.chats[0].leadId === l.id, f.chats);
  const a = (await w.api('POST', '/api/people/find', { email: ANN, clientId: 'acme' }, admin)).body.leads[0];
  ok('BytesFX sees all of it, to help with a request', a.locked && a.name === 'Ann Lee' && /mplants/.test(a.summary), a);
  let r = await w.api('DELETE', `/api/leads/${l.id}?chat=1`, undefined, { role: 'client', clientId: 'other' });
  ok('another client cannot delete it', r.status === 404 && w.locked().length === 1, r);
  r = await w.api('DELETE', `/api/leads/${l.id}?chat=1`);
  ok('the client can, with its chat', r.status === 200 && r.body.chat === 'deleted' && r.body.otherLeads === 0 && r.body.otherChats === 0 && !w.locked().length && !w.text().length, r);
  await w.say(c, 'about 500 pounds'); await w.settle(); ok('the person does not come back', !w.locked().length && !w.open().length, w.locked());
  await w.enquire(); ok('unless they write again', w.locked().length === 1);
}
{
  const w = await free(50); await w.enquire(); w.lead(700, { email: ANN, timestamp: Date.now() - 60 * DAY }); w.lead(701, { email: 'zed@farm.org' });
  const id = w.locked()[0].id; const r = await w.api('DELETE', '/api/leads/700?chat=1');
  ok('deleting a normal lead says that a locked one still holds the address', r.body.otherLeads === 1 && w.locked().length === 1, r.body);
  ok('the number of a locked lead is never taken for that of a normal one', (await w.api('DELETE', `/api/leads/${id}?chat=1`)).status === 200 && w.locked().length === 1 && !w.one('SELECT 1 FROM leads WHERE id = ?', id));
  for (const bad of ['locked-', 'locked-x', 'locked-1x', '7x']) ok(`"${bad}" is no lead`, (await w.api('DELETE', `/api/leads/${bad}?chat=1`)).status === 400);
  const near = (await w.api('POST', '/api/people/find', { email: 'nn@clinic.org' })).body.leads.find(x => x.locked);
  ok('an address that is only close is marked so', near?.near === true && !near.own && !near.name, near);
}
// ── The account goes ──
{
  const w = await free(); await w.enquire(); const o = {}; w.db.exec("UPDATE crm_settings SET plan = 'free' WHERE client_id = 'other'"); for (let i = 0; i < 50; i++) w.lead(2000 + i, { client_id: 'other', email: `x${i}@y.org`, timestamp: Date.now() - 5 * DAY });
  await w.say(o, NEED, { client: 'other' }); await w.say(o, ME, { client: 'other' }); await w.settle();
  ok('each client is told only of its own', w.locked().length === 2 && (await w.count()).count === 1 && (await w.count({ role: 'client', clientId: 'other' })).count === 1);
  ok('the time it was told is kept', !!w.one("SELECT 1 FROM locked_told WHERE client_id = 'acme'"));
  const r = await w.api('DELETE', '/api/admin/clients/acme', { confirm: 'acme' }, admin);
  ok('deleting the client deletes when it was last told', !w.one("SELECT 1 FROM locked_told WHERE client_id = 'acme'"));
  ok('deleting the client deletes its locked leads, and nobody else\'s', r.status === 200 && w.locked().length === 1 && w.locked()[0].client_id === 'other', [r, w.locked()]);
}
ok('nobody signed out sees the number', (await (async () => { const w = await free(); return w.crm.default.fetch(new Request('http://x/api/leads/locked'), w.env, w.ctx); })()).status === 401);
