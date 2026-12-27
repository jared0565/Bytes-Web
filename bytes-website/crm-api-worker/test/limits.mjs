// How long things are kept: BytesFX's own chats 12 months, its own leads 24 months unless they were won, and what is
// kept of a deleted account 24 months. Clients' leads and chats have no such limit: they are the client's.
import { createHmac } from 'node:crypto';
import { ok, world, setClock, HOUR } from './world.mjs';
const DAY = 24 * HOUR, HOUSE = 'default', admin = { role: 'admin', clientId: 'agency_demo' };
const daily = async (w, at) => { setClock(at); await w.crm.default.scheduled({ scheduledTime: Date.parse(at.slice(0, 10) + 'T03:07:00Z') }, w.env, w.ctx); await w.settle(); };
const T = (d) => Date.parse(`${d}T12:00:00Z`);

// ── Own leads ──
{
  const w = await world(), lead = (id, more) => w.lead(id, { client_id: HOUSE, timestamp: T('2027-01-10'), ...more });
  const mail = (id, ts, direction = 'out', status = 'sent') => w.db.prepare("INSERT INTO lead_messages (lead_id, client_id, direction, kind, status, ts) VALUES (?, 'default', ?, 'x', ?, ?)").run(id, direction, status, ts);
  const said = (c, session, ts) => w.db.prepare("INSERT INTO chat_logs (client_id, user_message, bot_response, timestamp, session_id) VALUES (?, 'hi', 'hello', ?, ?)").run(c, ts, session);
  lead(1); lead(2, { client_id: 'agency_demo' }); lead(3, { outcome: 'lost', closed_at: T('2028-12-01') }); lead(4, { updated_at: T('2029-01-01') });
  lead(5, { outcome: 'won', pipeline_stage: 'won' }); lead(6, { client_id: 'acme' }); lead(7, { last_reply_at: T('2027-06-01') });
  lead(8); mail(8, T('2027-06-01'), 'in'); lead(9); mail(9, T('2027-06-01')); lead(10, { session_id: 's10' }); said(HOUSE, 's10', T('2027-06-01'));
  lead(11); w.db.prepare("INSERT INTO email_sequences (lead_id, client_id, email_number, status, scheduled_for) VALUES (11, 'default', 1, 'sent', ?)").run(T('2027-06-01'));
  lead(12); mail(12, T('2027-06-01'), 'task', 'scheduled'); mail(12, T('2027-06-01'), 'out', 'failed'); lead(13, { timestamp: null });
  mail(1, T('2027-01-11')); w.db.prepare("INSERT INTO email_sequences (lead_id, client_id, email_number, status, scheduled_for) VALUES (1, 'default', 1, 'sent', ?)").run(T('2027-01-12'));
  const gone = []; w.env.FILES.delete = async (k) => { gone.push(...[].concat(k)); };
  const file = (id) => w.db.prepare("INSERT INTO lead_files (lead_id, client_id, name, r2_key, ts) VALUES (?, 'default', 'a.pdf', ?, 1)").run(id, `leads/${id}/a.pdf`); file(1); file(5);
  const ids = () => w.q('SELECT id FROM leads ORDER BY id').map(r => r.id).join();
  await daily(w, '2029-01-09T03:07:00Z'); ok('own leads: nothing goes a day too early', ids() === '1,2,3,4,5,6,7,8,9,10,11,12,13', ids());
  await daily(w, '2029-01-13T03:07:00Z');
  ok('own leads go 24 months after the last contact: open, lost, or only moved about in the dashboard', !/^(1|2|3|4|12)$/m.test(ids().split(',').join('\n')), ids());
  ok('a reply, an email in or out, a campaign email or the chat counts as contact', ['7', '8', '9', '10', '11'].every(i => ids().split(',').includes(i)), ids());
  ok('a won lead, a client\'s lead and a lead with no date stay', ['5', '6', '13'].every(i => ids().split(',').includes(i)), ids());
  ok('the emails go with the lead', !w.one('SELECT 1 AS n FROM lead_messages WHERE lead_id IN (1, 12)') && !w.one('SELECT 1 AS n FROM email_sequences WHERE lead_id = 1') && !!w.one('SELECT 1 AS n FROM lead_messages WHERE lead_id = 8'), w.q('SELECT * FROM lead_messages'));
  ok('and the files, but not a won lead\'s', gone.join() === 'leads/1/a.pdf' && w.q('SELECT lead_id FROM lead_files').map(r => r.lead_id).join() === '5', gone);
  await daily(w, '2029-06-03T03:07:00Z'); ok('and the rest in their turn', ids() === '5,6,13', ids());
}
{
  const w = await world(); w.lead(1, { client_id: HOUSE, timestamp: T('2027-01-10') });
  setClock('2029-02-01T10:07:00Z'); await w.crm.default.scheduled({ scheduledTime: Date.parse('2029-02-01T10:07:00Z') }, w.env, w.ctx); await w.settle();
  ok('it runs once a day, not every hour', w.leads() !== '', w.leads());
}

// ── Own chats ──
{
  const w = await world(), said = (c, session, day, text = 'hi') => w.db.prepare("INSERT INTO chat_logs (client_id, user_message, bot_response, timestamp, session_id) VALUES (?, ?, 'hello', ?, ?)").run(c, text, T(day), session);
  said(HOUSE, 'old', '2027-01-10', 'a'); said(HOUSE, 'old', '2027-01-11', 'b'); said(HOUSE, 'both', '2027-01-10', 'c'); said(HOUSE, 'both', '2027-03-01', 'd');
  said(HOUSE, null, '2027-01-10', 'e'); said(HOUSE, null, '2027-03-01', 'f'); said('agency_demo', 'demo', '2027-01-10', 'g'); said('acme', 'both', '2027-01-10', 'h');
  w.lead(1, { client_id: HOUSE, timestamp: T('2027-01-10'), session_id: 'old' });
  await daily(w, '2028-01-11T03:07:00Z'); ok('own chats: a chat stays until 12 months after its last message', w.text().join('') === 'abcdfh', w.text());
  await daily(w, '2028-01-12T03:07:00Z'); ok('then all of it goes, and a client\'s chat stays', w.text().join('') === 'cdfh', w.text());
  ok('its lead stays: that has 24 months', w.leads() !== '', w.leads());
  await daily(w, '2028-03-03T03:07:00Z'); ok('a chat that went on goes later, in one piece', w.text().join('') === 'h', w.text());
}

{
  // They chatted again 13 months after the enquiry. That chat goes before the lead does, and must not take the date with it
  const w = await world(); w.lead(1, { client_id: HOUSE, timestamp: T('2027-01-10'), session_id: 's' });
  w.db.prepare("INSERT INTO chat_logs (client_id, user_message, timestamp, session_id) VALUES ('default', 'again', ?, 's')").run(T('2028-02-10'));
  await daily(w, '2029-02-12T03:07:00Z'); const chat = w.text().length; await daily(w, '2029-02-13T03:07:00Z'); await daily(w, '2030-02-09T03:07:00Z');
  ok('a lead whose chat has gone still counts from that chat', !chat && w.leads() !== '', { chat, leads: w.leads() });
  await daily(w, '2030-02-12T03:07:00Z'); ok('and goes 24 months after it', w.leads() === '', w.leads());
}

for (const [how, act] of [['deleted by hand', (w) => w.api('DELETE', '/api/chats/s?clientId=default&messages=1', undefined, admin)],
  ['a returning customer\'s, in a chat of its own', async (w) => { w.db.exec("UPDATE chat_logs SET session_id = 'new'"); const body = JSON.stringify({ leadId: 1, sessionId: 'new' }), ts = Date.now();
    const r = await w.crm.default.fetch(new Request('http://x/api/webhooks/returning', { method: 'POST', headers: { 'X-Bytes-Timestamp': String(ts), 'X-Bytes-Signature': createHmac('sha256', 'shared').update(`${ts}.${body}`).digest('hex') }, body }), w.env, w.ctx); w.db.exec('DELETE FROM chat_logs'); return r; }]]) {
  const w = await world(); setClock('2028-02-10T12:00:00Z'); w.lead(1, { client_id: HOUSE, timestamp: T('2027-01-10'), session_id: 's' });
  w.db.prepare("INSERT INTO chat_logs (client_id, user_message, timestamp, session_id) VALUES ('default', 'again', ?, 's')").run(Date.now() - 1000);
  const r = await act(w); await daily(w, '2030-02-09T03:07:00Z'); const kept = w.leads() !== ''; await daily(w, '2030-02-12T03:07:00Z');
  ok(`a chat that is gone (${how}) still dates the last contact`, r.status === 200 && kept && w.leads() === '', { st: r.status, kept, leads: w.leads() });
}

// ── What is kept of a deleted account ──
const OWNER = 'o.wner+shop@gmail.com', FORM = 'email_used:owner@gmail.com';
async function deleted({ email = OWNER } = {}) {
  const w = await world(), kv = w.env.OAUTH_TOKENS; w.kv = kv;
  w.db.prepare("INSERT INTO users (id, email, name, provider, social_id, created_at) VALUES (5, ?, 'Owner', 'google', 'g5', ?), (6, 'neighbour@farm.org', 'N', 'google', 'g6', 1)").run(email, Date.now());
  await kv.put(`email_client:${email}`, 'acme'); await kv.put('email_client:neighbour@farm.org', 'other');
  w.register = async (id, address) => { const proof = crypto.randomUUID(); await kv.put(`signup_proof:${proof}`, JSON.stringify({ email: address, userId: 5, provider: 'google', nonce: 'n' }));
    const r = await w.crm.default.fetch(new Request('http://x/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `9.9.9.${++w.ip || (w.ip = 1)}` }, body: JSON.stringify({ clientId: id, signupProof: proof, settings: { companyName: 'X', website: 'acme.com' } }) }), w.env, w.ctx); await w.settle(); return { st: r.status, ...(await r.json()) }; };
  await w.api('GET', '/api/admin/clients', undefined, admin); // marks the owners' addresses as used
  await w.register('nobody', 'x@y'); // makes the claims table
  w.db.exec("INSERT OR IGNORE INTO signup_claims (kind, value, client_id, at, done) VALUES ('email', 'hash-of-owner', 'acme', 1, 1), ('email', 'hash-of-other', 'other', 1, 1)");
  w.db.exec("INSERT INTO website_trials (domain, client_id, at) VALUES ('acme.com', 'acme', 1), ('farm.org', 'other', 1)");
  setClock('2027-01-10T12:00:00Z');
  const r = await w.api('DELETE', '/api/admin/clients/acme', { confirm: 'acme' }, admin);
  if (r.status !== 200) console.log('FAIL', 'set-up: the client is deleted', JSON.stringify(r));
  w.rows = () => ({ user: !!w.one('SELECT 1 AS n FROM users WHERE id = 5'), twofa: !!w.one('SELECT 1 AS n FROM user_2fa WHERE user_id = 5'), site: !!w.one("SELECT 1 AS n FROM website_trials WHERE client_id = 'acme'"),
    claims: w.one("SELECT COUNT(*) AS n FROM signup_claims WHERE client_id = 'acme'").n, line: !!w.one("SELECT 1 AS n FROM settings_history WHERE client_id = 'acme'") });
  w.all = async () => Object.values(w.rows()).every(Boolean) && !!(await kv.get(FORM)); w.none = async () => !Object.values(w.rows()).some(Boolean) && !(await kv.get(FORM));
  w.others = async () => !!w.one('SELECT 1 AS n FROM users WHERE id = 6') && !!w.one("SELECT 1 AS n FROM website_trials WHERE client_id = 'other'") && !!w.one("SELECT 1 AS n FROM signup_claims WHERE value = 'hash-of-other'") && !!(await kv.get('email_used:neighbour@farm.org'));
  return w;
}
{
  const w = await deleted();
  ok('a deleted account: its sign-up details are kept', await w.all(), w.rows());
  await daily(w, '2029-01-09T03:07:00Z'); ok('for 24 months from the deletion, not from the sign-up', await w.all(), w.rows());
  ok('and until then the address cannot register again', (await w.register('acme-new1', OWNER)).used === true, '');
  // The hourly job that prunes the settings history has run for hours by the time this one does
  for (const at of ['2029-01-10T13:07:00Z', '2029-01-10T14:07:00Z']) { setClock(at); await w.crm.default.scheduled({ scheduledTime: Date.parse(at) }, w.env, w.ctx); await w.settle(); }
  ok('the settings history job leaves the line that dates the deletion', w.rows().line, w.rows());
  await daily(w, '2029-01-11T03:07:00Z');
  ok('then they all go: user, two-step row, website, claims, used address and the line itself', await w.none(), { ...w.rows(), mark: await w.kv.get(FORM) });
  ok('nothing readable of the client ID is left', !JSON.stringify(w.q('SELECT * FROM signup_claims')).includes('acme'), w.q('SELECT * FROM signup_claims'));
  ok('another client\'s stay', await w.others(), '');
  const r = await w.register('acme', 'someone@else.org'); ok('the old client ID is still refused: it may be on a website', r.st === 409 && !r.used, r);
  const again = await w.register('acme-new2', OWNER); ok('and the address can register again', again.st === 200, again);
}
{
  const w = await deleted(); await w.api('POST', '/api/admin/used-emails/release', { email: OWNER }, admin); setClock('2027-02-01T12:00:00Z');
  const r = await w.register('bee-1234', OWNER); await daily(w, '2029-01-12T03:07:00Z');
  ok('an address released and registered again keeps its user and its mark', r.st === 200 && w.rows().user && JSON.parse(await w.kv.get(FORM) || '{}').clientId === 'bee-1234', { r, ...w.rows() });
  ok('while the rest of the first account goes', !w.rows().site && !w.rows().line, w.rows());
}
{
  const w = await deleted(); w.db.exec('UPDATE users SET created_at = 1 WHERE id = 5'); await w.api('POST', '/api/admin/used-emails/release', { email: OWNER }, admin);
  await daily(w, '2029-01-09T03:07:00Z'); ok('releasing an address does not shorten the 24 months', w.rows().user && w.rows().twofa, w.rows());
  await daily(w, '2029-01-12T03:07:00Z');
  ok('an address released and never used again goes too', await w.none(), w.rows());
}
{
  const w = await deleted(); await w.api('POST', '/api/admin/used-emails/release', { email: OWNER }, admin);
  const put = w.kv.put; w.kv.put = async (k, v) => { if (k.startsWith('setup:')) throw new Error('down'); return put(k, v); };
  let st = 0; try { st = (await w.register('cee-1234', OWNER)).st; } catch (_) { st = 500; } w.kv.put = put;
  const m = JSON.parse(await w.kv.get(FORM) || '{}'); ok('a sign-up that fails puts the released mark back as it was', st !== 200 && m.clientId === 'acme' && !!m.released, { st, m });
  await daily(w, '2029-01-12T03:07:00Z'); ok('so the first account is still forgotten in time', await w.none(), w.rows());
}
{
  const w = await deleted(); await w.kv.put(`email_client:${OWNER}`, 'other'); await daily(w, '2029-01-12T03:07:00Z');
  ok('an owner who has another chatbot by now keeps their user row', w.rows().user && !w.rows().site && !w.rows().line, w.rows());
}
{
  const w = await deleted({ email: 'boss@bytesfx.com' }); await daily(w, '2029-01-12T03:07:00Z');
  ok('an admin\'s own user row stays: they sign in with it', w.rows().user && !w.rows().line, w.rows());
}
for (const [what, breakIt] of [['the database', (w) => w.faults.push({ re: /website_trials WHERE/, times: 1 })], ['the key store', (w) => { const del = w.kv.delete; let n = 0; w.kv.delete = async (k) => { if (k === FORM && !n++) throw new Error('down'); return del(k); }; }],
  ['reading the used address', (w) => { const get = w.kv.get; let n = 0; w.kv.get = async (k) => { if (k === FORM && !n++) throw new Error('down'); return get(k); }; }]]) {
  const w = await deleted(); breakIt(w); await daily(w, '2029-01-12T03:07:00Z');
  const half = w.rows().line; await daily(w, '2029-01-13T03:07:00Z');
  ok(`a fault in ${what} halfway: the line stays, and the next day finishes it`, half && await w.none(), { half, ...w.rows() });
}
{
  const w = await deleted(); w.db.exec("UPDATE settings_history SET old_value = '\"unfinished\"' WHERE client_id = 'acme'"); await daily(w, '2029-01-12T03:07:00Z');
  ok('a deletion that never finished is left for an admin', await w.all(), w.rows());
}
{
  const w = await deleted(); w.db.exec("INSERT INTO crm_settings (client_id, plan) VALUES ('acme', 'pro')"); await daily(w, '2029-01-12T03:07:00Z');
  ok('a client that was made again is left alone', w.rows().site && w.rows().user && w.rows().claims > 0, w.rows());
}
{
  const w = await world(); await w.api('GET', '/api/admin/clients', undefined, admin);
  w.db.exec("INSERT INTO settings_history (client_id, ts, actor, store, field, new_value) VALUES ('agency_demo', 1, 'a', 'client', 'client', '\"deleted\"')");
  w.db.exec("INSERT INTO users (id, email, created_at) VALUES (9, 'boss@bytesfx.com', 1)"); await w.env.OAUTH_TOKENS.put('email_used:boss@bytesfx.com', JSON.stringify({ email: 'boss@bytesfx.com', clientId: 'agency_demo', at: 1 }));
  w.faults.push({ re: /^DELETE FROM settings_history WHERE ts/, times: 1 }); await daily(w, '2029-01-12T03:07:00Z'); // the line is still there when the job looks
  const kept = !!(await w.env.OAUTH_TOKENS.get('email_used:boss@bytesfx.com')); await daily(w, '2029-01-13T03:07:00Z');
  ok('BytesFX\'s own account is never taken for a deleted one', kept && !w.one("SELECT 1 AS n FROM settings_history WHERE client_id = 'agency_demo'"), '');
}
