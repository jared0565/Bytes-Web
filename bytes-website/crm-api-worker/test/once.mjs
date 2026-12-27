// Every sign-up confirms its email by link, and an email registers once (until 24 months after its client is deleted: limits.mjs).
//
// A Google or LinkedIn sign-in used to be proof enough of the email, so a sign-up could skip the
// emailed link. And an email was only held while its chatbot lived: deleting the client freed it,
// and "name+2@gmail.com" was a new address every time, so one person could take trial after trial.
// Now:
//   - no provider sign-in gives a proof; only the confirmed link does;
//   - a sign-up leaves a mark that outlives the client, kept under one form of the address, so the
//     other spellings of the same mailbox count as used too;
//   - a used address gets the reply any address gets, and is told by email: only the mailbox's owner
//     learns that it was used;
//   - an admin can see the marks and lift one.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT DEFAULT 'free', trial_started_at INTEGER DEFAULT 0, trial_ends_at INTEGER DEFAULT 0);
CREATE TABLE users (id INTEGER PRIMARY KEY, social_id TEXT, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT);`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; },
  all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null,
  run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const kvs = () => { const mp = new Map(); return { mp, get: async k => mp.get(k) ?? null, put: async (k, v) => { mp.set(k, v); }, delete: async k => mp.delete(k),
  list: async ({ prefix = '' } = {}) => ({ keys: [...mp.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) }; };
const OT = kvs(), CS = kvs();
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: OT, CLIENT_SETTINGS: CS, ADMIN_EMAILS: 'boss@bytesfx.com',
  FILES: { delete: async () => {} }, GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', LINKEDIN_CLIENT_ID: 'lid', LINKEDIN_CLIENT_SECRET: 'ls',
  FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/', FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/' };
OT.mp.set('mail:default', JSON.stringify({ provider: 'resend', apiKey: 'test-key', fromEmail: 'contact@bytesfx.test', fromName: 'BytesFX' }));

// The mail service and the sign-in providers, played here
const sent = [];
let who = {};
globalThis.fetch = async (u, opt = {}) => {
  u = String(u);
  if (u.includes('dns-query')) throw new Error('no DNS in this suite');
  if (u.startsWith('https://api.resend.com/')) { const b = JSON.parse(opt.body); sent.push({ to: b.to[0], subject: b.subject, html: b.html }); return new Response('{}'); }
  return /token/i.test(u.split('?')[0]) ? new Response(JSON.stringify({ access_token: 'a' })) : new Response(JSON.stringify(who));
};
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0;
const call = async (method, path, body, tok) => { const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.7.${Math.floor(++ip / 250)}.${ip % 250}` }; if (tok) h.Authorization = 'Bearer ' + tok;
  const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} });
  return [r.status, await r.clone().json().catch(() => ({})), r]; };
const post = (path, body, tok) => call('POST', path, body, tok);
const get = (path, tok) => call('GET', path, null, tok);
const nonce = (c) => c.repeat(32);
const tokenIn = (m) => { try { return new URL(m.html.match(/href="([^"]+)"/)[1]).searchParams.get('email_token') || ''; } catch { return ''; } };
const anHourLater = () => [...OT.mp.keys()].filter(k => k.startsWith('rl:')).forEach(k => OT.mp.delete(k));
const marks = () => [...OT.mp.keys()].filter(k => k.startsWith('email_used:')).map(k => k.slice(11)).sort().join();
const proofs = () => [...OT.mp.keys()].filter(k => k.startsWith('signup_proof:')).length;
// Asks for a link. Returns the status, the reply and how many emails went out.
const ask = async (email) => { anHourLater(); const n = sent.length; const [st, j] = await post('/api/signup/email-link', { email }); return { st, j, mails: sent.length - n }; };
// What the page is told is the same for every address. Which email went out tells them apart:
const reply = (r) => `${r.st} ${JSON.stringify(r.j)}`;
// a sign-up link for an address that may sign up,
const fresh = (r) => r.st === 200 && r.j.success === true && r.mails === 1 && /create your BytesFX chatbot/i.test(sent.at(-1).subject) && !!tokenIn(sent.at(-1));
// and for a used one the notice, to that address, with no link in it
const toldByEmail = (r, to) => r.st === 200 && r.j.success === true && r.j.used === undefined && r.mails === 1 && sent.at(-1).to === to.toLowerCase()
  && /already been used to create a BytesFX chatbot/i.test(sent.at(-1).html) && !/href=|email_token=|email_signin=/.test(sent.at(-1).html);
// The whole sign-up for one address: link, confirm, register
const signUp = async (email, clientId) => {
  const a = await ask(email);
  if (a.st !== 200 || !a.mails) return { st: a.st, j: a.j };
  const [, c] = await post('/api/signup/email-confirm', { token: tokenIn(sent.at(-1)), nonce: nonce('n') });
  const [st, j] = await post('/api/register', { clientId, signupProof: c.signupProof, settings: { companyName: clientId, website: `${clientId}.com` } });
  return { st, j };
};
const admin = await mod.signJWT({ role: 'admin' }, 'x'), client = await mod.signJWT({ role: 'client', clientId: 'kim-0001' }, 'x');
db.exec("INSERT INTO crm_settings (client_id) VALUES ('kim-0001')"); // a live client: a deleted one's session is refused outright
await get('/api/leads', admin); // creates the sales tables a client deletion clears

// ── A provider sign-in is not proof of the email ─────────────────────────────
const signIn = async (provider, user, n) => {
  who = user;
  const [, , start] = await get(`/api/auth/${provider}?n=${n}`);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const [, , back] = await get(`/api/auth/${provider}/callback?code=c&state=${encodeURIComponent(state)}`);
  const token = new URL(back.headers.get('location')).searchParams.get('social_token');
  return (await get(`/api/auth/exchange?token=${token}&nonce=${n}`))[1];
};
const gg = await signIn('google', { id: 'g1', email: 'gus@example.com', verified_email: true, name: 'Gus' }, nonce('g'));
ok('a Google sign-in with a confirmed email hands back the name and email, and no proof', gg.email === 'gus@example.com' && gg.name === 'Gus' && !gg.signupProof && proofs() === 0, JSON.stringify(gg));
const li = await signIn('linkedin', { sub: 'l1', email: 'lia@example.com', email_verified: true, name: 'Lia' }, nonce('l'));
ok('a LinkedIn sign-in hands back no proof either', li.email === 'lia@example.com' && !li.signupProof && proofs() === 0, JSON.stringify(li));
let [st, j] = await post('/api/register', { clientId: 'gus-1234', settings: { companyName: 'Gus', website: 'gus.com' } });
ok('so a sign-up straight after a sign-in is refused, and told to confirm the email', st === 401 && j.needsSignIn === true && /confirm your email/i.test(j.error) && !CS.mp.has('client:gus-1234'), `${st} ${JSON.stringify(j)}`);
let r = await signUp('gus@example.com', 'gus-1234');
ok('the same address signs up once its link is confirmed', r.st === 200 && OT.mp.get('email_client:gus@example.com') === 'gus-1234', `${r.st} ${JSON.stringify(r.j)}`);

// ── A sign-up leaves a mark ──────────────────────────────────────────────────
r = await signUp('A.my+Shop@Gmail.com', 'amy-1234');
ok('(the sign-up worked)', r.st === 200, `${r.st} ${JSON.stringify(r.j)}`);
const mark = JSON.parse(OT.mp.get('email_used:amy@gmail.com') || 'null');
ok('the mark is kept under one form of the address, with the address as typed and its client', mark?.email === 'a.my+shop@gmail.com' && mark?.clientId === 'amy-1234' && mark?.at > 0, `${marks()} ${JSON.stringify(mark)}`);

// ── Other spellings of the same mailbox ──────────────────────────────────────
for (const [email, why] of [['amy@gmail.com', 'without the dots and the tag'], ['a.m.y@gmail.com', 'other dots'], ['amy+two@gmail.com', 'another tag'], ['AMY@googlemail.com', 'Gmail\'s other domain']]) {
  r = await ask(email);
  ok(`a look-alike is told by email that the address is used, and sent no link (${why})`, toldByEmail(r, email), `${email}: ${reply(r)} mails ${r.mails} ${sent.at(-1)?.subject}`);
}
r = await ask('a.my+shop@gmail.com');
ok('the owner typing their own address is still sent a sign-in link', r.st === 200 && r.j.success === true && r.mails === 1 && /sign-in link/i.test(sent.at(-1).subject), `${r.st} ${JSON.stringify(r.j)} ${sent.at(-1)?.subject}`);
const usedReply = await ask('amy@gmail.com'), usedMail = sent.at(-1), freshReply = await ask('never-seen@site.com');
ok('the page is told the same for a used address as for one never seen', reply(usedReply) === reply(freshReply) && fresh(freshReply), `${reply(usedReply)} | ${reply(freshReply)}`);
ok('the notice says someone asked, and that the address cannot be used again', /Someone asked to create a BytesFX chatbot with this email address\./.test(usedMail?.html || '') && /It cannot be used to create another\./.test(usedMail?.html || ''), usedMail?.html?.slice(0, 80));
ok('no em dash in the notice', !!usedMail && !/—/.test(usedMail.subject + usedMail.html));
// The limit of three emails an hour to one mailbox counts the notice too
{ anHourLater(); const codes = []; for (const e of ['amy@gmail.com', 'amy+1@gmail.com', 'amy+2@gmail.com', 'amy+3@gmail.com']) codes.push((await post('/api/signup/email-link', { email: e }))[0]);
  ok('a used mailbox is sent at most three notices an hour, whatever the spelling', codes.join() === '200,200,200,429', codes.join()); }
// Outside Gmail a dot is part of the address, and so is a tag (see the section on providers below)
r = await signUp('bob.ray@site.com', 'bob-1234');
ok('(a second sign-up worked)', r.st === 200 && marks().includes('bob.ray@site.com'), `${r.st} ${marks()}`);
r = await ask('bobray@site.com');
ok('outside Gmail, an address without the dot is another mailbox and may sign up', r.st === 200 && r.mails === 1 && /create your BytesFX chatbot/i.test(sent.at(-1).subject), `${r.st} ${JSON.stringify(r.j)}`);
r = await ask('bob.ray+promo@site.com');
ok('and with a tag it is another mailbox too', r.st === 200 && r.mails === 1 && /create your BytesFX chatbot/i.test(sent.at(-1).subject), `${r.st} ${JSON.stringify(r.j)}`);

// ── Deleting the client does not free the email ──────────────────────────────
[st, j] = await call('DELETE', '/api/admin/clients/amy-1234', { confirm: 'amy-1234' }, admin);
ok('(the client is deleted, and its sign-in link with it)', st === 200 && !OT.mp.has('email_client:a.my+shop@gmail.com') && !CS.mp.has('client:amy-1234'), `${st} ${JSON.stringify(j)}`);
ok('the mark outlives the client', !!OT.mp.get('email_used:amy@gmail.com'), marks());
r = await ask('a.my+shop@gmail.com');
ok('the same address cannot ask for a sign-up link again', toldByEmail(r, 'a.my+shop@gmail.com'), `${reply(r)} ${sent.at(-1)?.subject}`);
r = await ask('amy@gmail.com');
ok('nor can a look-alike of it', toldByEmail(r, 'amy@gmail.com'), `${reply(r)} ${sent.at(-1)?.subject}`);
// A link sent before the address was used, and a proof left over from before
OT.mp.set('email_link:77777777-2222-4333-8444-555555555555', JSON.stringify({ kind: 'signup', email: 'amy+late@gmail.com' }));
[st, j] = await post('/api/signup/email-confirm', { token: '77777777-2222-4333-8444-555555555555', nonce: nonce('a') });
ok('a link that was already out gives no proof', st === 409 && j.used === true && !j.signupProof, `${st} ${JSON.stringify(j)}`);
OT.mp.set('signup_proof:88888888-2222-4333-8444-555555555555', JSON.stringify({ email: 'a.m.y@gmail.com' }));
[st, j] = await post('/api/register', { clientId: 'amy-again', signupProof: '88888888-2222-4333-8444-555555555555', settings: { companyName: 'Amy', website: 'amy-again.com' } });
ok('and a proof that was already out creates nothing', st === 409 && j.used === true && !CS.mp.has('client:amy-again') && !OT.mp.has('email_client:a.m.y@gmail.com'), `${st} ${JSON.stringify(j)}`);

// ── Owners from before the marks existed ─────────────────────────────────────
OT.mp.set('email_client:oldowner@fastmail.com', 'old-1'); CS.mp.set('client:old-1', '{}');
OT.mp.set('email_client:older@site.com', 'old-2'); CS.mp.set('client:old-2', '{}');
db.exec("INSERT INTO crm_settings (client_id, plan) VALUES ('old-1','free'),('old-2','free')");
[st, j] = await call('DELETE', '/api/admin/clients/old-2', { confirm: 'old-2' }, admin);
ok('deleting a client from before leaves its owner\'s mark', st === 200 && !!OT.mp.get('email_used:older@site.com'), `${st} ${marks()}`);
ok('(the other one has no mark yet)', !OT.mp.get('email_used:oldowner@fastmail.com'), marks());
[st, j] = await get('/api/admin/clients', admin);
ok('opening the client list marks every owner there is', st === 200 && JSON.parse(OT.mp.get('email_used:oldowner@fastmail.com') || '{}').clientId === 'old-1', `${st} ${marks()}`);
r = await ask('oldowner+x@fastmail.com');
ok('so a look-alike of an older owner is refused too', toldByEmail(r, 'oldowner+x@fastmail.com'), `${reply(r)} ${sent.at(-1)?.subject}`);

// ── The admin's list, and lifting a mark ─────────────────────────────────────
[st, j] = await get('/api/admin/used-emails', client);
ok('a client cannot see the used emails', st === 403 && !j.emails, `${st} ${JSON.stringify(j)}`);
[st, j] = await get('/api/admin/used-emails');
ok('nor can someone who is not signed in', st === 401, `${st}`);
[st, j] = await get('/api/admin/used-emails', admin);
const row = (e) => (j.emails || []).find(x => x.email === e);
ok('an admin sees each used email, the client it made, and whether that chatbot is still there', st === 200 && j.emails.length === 5 && row('a.my+shop@gmail.com')?.clientId === 'amy-1234' && row('a.my+shop@gmail.com')?.live === '' && row('bob.ray@site.com')?.live === 'bob-1234', `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/admin/used-emails/release', { email: 'amy@gmail.com' }, client);
ok('a client cannot release an email', st === 403 && !!OT.mp.get('email_used:amy@gmail.com'), `${st}`);
[st, j] = await post('/api/admin/used-emails/release', { email: 'bob.ray@site.com' }, admin);
ok('an email whose chatbot is still there is not released', st === 409 && /bob-1234/.test(j.error) && !!OT.mp.get('email_used:bob.ray@site.com'), `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/admin/used-emails/release', { email: 'never@site.com' }, admin);
ok('an email that was never used has nothing to release', st === 404, `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/admin/used-emails/release', { email: 'not-an-email' }, admin);
ok('a bad address is refused', st === 400, `${st}`);
[st, j] = await post('/api/admin/used-emails/release', { email: 'amy@gmail.com' }, admin);
ok('an admin releases the email of a deleted client, under any spelling of it', st === 200 && j.success === true && !!JSON.parse(OT.mp.get('email_used:amy@gmail.com')).released && !(await get('/api/admin/used-emails', admin))[1].emails.some(e => e.key === 'amy@gmail.com'), `${st} ${JSON.stringify(j)} ${marks()}`);
[st] = await post('/api/admin/used-emails/release', { email: 'amy@gmail.com' }, admin);
ok('a released email is not marked as used any more', st === 404, `${st}`);
r = await signUp('amy@gmail.com', 'amy-5678');
ok('and it can sign up again', r.st === 200 && OT.mp.get('email_client:amy@gmail.com') === 'amy-5678' && JSON.parse(OT.mp.get('email_used:amy@gmail.com')).clientId === 'amy-5678', `${r.st} ${JSON.stringify(r.j)}`);

// ── Admins ───────────────────────────────────────────────────────────────────
r = await ask('boss+x@bytesfx.com');
ok('nothing above made a client it should not have', [...CS.mp.keys()].sort().join() === 'client:amy-5678,client:bob-1234,client:gus-1234,client:old-1', [...CS.mp.keys()].sort().join());

// ── Which spellings are one mailbox: only where the provider says so ────────
// A tag (name+tag@) reaches name@ at Gmail, Proton, Fastmail, Yandex and Outlook.com: their own help
// pages say so. Anywhere else name+tag@ may be another person's mailbox, so the address is kept whole:
// dropping the tag would let one person use up another's one sign-up.
r = await signUp('pat@corp.test', 'pat-1234');
ok('(a sign-up on a business domain worked)', r.st === 200, `${r.st} ${JSON.stringify(r.j)}`);
r = await ask('pat+shop@corp.test');
ok('on any other domain, a tag makes another mailbox, which may sign up', r.st === 200 && r.mails === 1 && /create your BytesFX chatbot/i.test(sent.at(-1).subject), `${r.st} ${JSON.stringify(r.j)}`);
r = await signUp('quin+team@corp.test', 'quin-1234');
ok('and a tagged sign-up does not use up the address without the tag', r.st === 200 && fresh(await ask('quin@corp.test')) && marks().includes('quin+team@corp.test'), `${r.st} ${marks()}`);
// Microsoft's Outlook.com page names outlook.com only, so its other domains are kept whole
r = await signUp('ray@hotmail.com', 'ray-1234');
ok('a provider that does not document it is treated like any other domain', r.st === 200 && fresh(await ask('ray+shop@hotmail.com')), `${r.st}`);
// A tagged Outlook.com sign-up uses up the mailbox: another tag, or none, is the same inbox
r = await signUp('val+1@outlook.com', 'val-1234');
ok('(a tagged Outlook.com sign-up worked, marked under the untagged form)', r.st === 200 && marks().includes('val@outlook.com') && !marks().includes('val+1@outlook.com'), `${r.st} ${marks()}`);
for (const email of ['val+2@outlook.com', 'val@outlook.com']) {
  const again = await ask(email);
  ok(`after val+1@outlook.com signed up, ${email} is the same mailbox and is refused`, toldByEmail(again, email), `${reply(again)} ${sent.at(-1)?.subject}`);
}
let n = 0;
for (const domain of ['gmail.com', 'googlemail.com', 'proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me', 'fastmail.com', 'fastmail.fm', 'yandex.com', 'yandex.ru', 'outlook.com']) {
  const name = `tess${++n}`;
  r = await signUp(`${name}@${domain}`, `tess-${1000 + n}`);
  const tagged = await ask(`${name}+shop@${domain}`);
  ok(`at ${domain}, a tag is the same mailbox and is refused`, r.st === 200 && toldByEmail(tagged, `${name}+shop@${domain}`), `${r.st} ${reply(tagged)} ${sent.at(-1)?.subject}`);
}
r = await signUp('uma+a@proton.me', 'uma-1234');
ok('the same name at another domain of one provider is another address', r.st === 200 && fresh(await ask('uma@pm.me')), `${r.st}`);

// ── Releasing a mark by the key the list shows ───────────────────────────────
// The admin's list names each mark by its key. A mark left by an older rule (tags dropped everywhere)
// sits under a key that today's rule would not work out from its address, so release goes by the key,
// and frees the mailbox's claim under that key too.
r = await signUp('lee@corp.test', 'lee-1234');
[st] = await call('DELETE', '/api/admin/clients/lee-1234', { confirm: 'lee-1234' }, admin);
OT.mp.set('email_used:lee@corp.test', JSON.stringify({ email: 'lee+old@corp.test', clientId: 'lee-1234', at: 1 }));
[, j] = await get('/api/admin/used-emails', admin);
const old = (j.emails || []).find(x => x.email === 'lee+old@corp.test');
ok('(an old mark, listed with its key)', r.st === 200 && st === 200 && old?.key === 'lee@corp.test', `${r.st} ${st} ${JSON.stringify(old)}`);
[st, j] = await post('/api/admin/used-emails/release', { key: old?.key }, admin);
ok('an admin releases it by its key', st === 200 && j.success === true && !!JSON.parse(OT.mp.get('email_used:lee@corp.test')).released, `${st} ${JSON.stringify(j)}`);
r = await signUp('lee@corp.test', 'lee-5678');
ok('and the mailbox can sign up again: its claim went with the mark', r.st === 200, `${r.st} ${JSON.stringify(r.j)}`);
[st, j] = await post('/api/admin/used-emails/release', { key: 'not-a-key' }, admin);
ok('a key that is not an address is refused', st === 400, `${st}`);
