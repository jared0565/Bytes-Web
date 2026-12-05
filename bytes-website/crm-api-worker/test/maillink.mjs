// Signing up and signing in with a link sent by email.
//
// A sign-up needs proof of the email. Until now only a Google, Facebook or LinkedIn sign-in gave
// one, so someone without such an account could not sign up, and a Facebook sign-in was trusted
// although Facebook does not say whether the email is confirmed. Now:
//   - the onboarding page can send a link to a typed email; opening it and pressing the button is
//     the proof, and the sign-up carries on as after a Google sign-in;
//   - no provider sign-in gives a proof by itself any more (see once.mjs): its email goes through
//     the same link;
//   - the dashboard can send a sign-in link, so an account made this way can be signed in to.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT DEFAULT 'free', trial_started_at INTEGER DEFAULT 0, trial_ends_at INTEGER DEFAULT 0);
CREATE TABLE users (id INTEGER PRIMARY KEY, social_id TEXT, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, session_id TEXT, timestamp INTEGER);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, timestamp INTEGER);`);
const prep = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; },
  all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null,
  run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }; return o; };
const ttls = {};
const kvs = () => { const mp = new Map(); return { mp, get: async k => mp.get(k) ?? null, put: async (k, v, opt = {}) => { ttls[k] = opt.expirationTtl; mp.set(k, v); }, delete: async k => mp.delete(k), list: async () => ({ keys: [] }) }; };
const OT = kvs(), CS = kvs();
const env = { DB: { prepare: prep, batch: async s => Promise.all(s.map(x => x.run())) }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: OT, CLIENT_SETTINGS: CS, ADMIN_EMAILS: 'boss@bytesfx.com',
  GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', FACEBOOK_CLIENT_ID: 'fid', FACEBOOK_CLIENT_SECRET: 'fs',
  FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/', FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/' };
// The Bytes website's own sender, as the dashboard saves it
OT.mp.set('mail:default', JSON.stringify({ provider: 'resend', apiKey: 'test-key', fromEmail: 'contact@bytesfx.test', fromName: 'BytesFX' }));

// The mail service and the sign-in providers, played here
const sent = [];        // every email handed to the mail service
let mailWorks = true;
let who = {};           // the account a provider sign-in returns
globalThis.fetch = async (u, opt = {}) => {
  u = String(u);
  if (u.includes('dns-query')) throw new Error('no DNS in this suite');
  if (u.startsWith('https://api.resend.com/')) {
    if (!mailWorks) return new Response(JSON.stringify({ message: 'down' }), { status: 500 });
    const b = JSON.parse(opt.body); sent.push({ to: b.to[0], from: b.from, subject: b.subject, html: b.html }); return new Response('{}');
  }
  // A provider's token call, then its "who is this" call (Facebook's carries the token in its address)
  return /\/token$|\/oauth\/access_token\?/.test(u) ? new Response(JSON.stringify({ access_token: 'a' })) : new Response(JSON.stringify(who));
};
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0;
const call = async (method, path, body, o = {}) => { const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': o.ip || `10.6.${Math.floor(++ip / 250)}.${ip % 250}`, ...(o.headers || {}) }; if (o.tok) h.Authorization = 'Bearer ' + o.tok;
  return mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} }); };
const post = async (path, body, o) => { const r = await call('POST', path, body, o); return [r.status, await r.json().catch(() => ({}))]; };
const get = async (path, o) => { const r = await call('GET', path, null, o); return [r.status, await r.json().catch(() => ({}))]; };
const nonce = (c) => c.repeat(32);
// The link in the newest email, and the token in it
const lastLink = () => (sent.at(-1)?.html.match(/href="([^"]+)"/) || [])[1] || '';
const tokenIn = (link) => { try { const q = new URL(link).searchParams; return q.get('email_token') || q.get('email_signin') || ''; } catch { return ''; } };
const links = () => [...OT.mp.keys()].filter(k => k.startsWith('email_link:')).length;
// An hour passes: the per-address counters are gone
const anHourLater = () => [...OT.mp.keys()].filter(k => k.startsWith('rl:')).forEach(k => OT.mp.delete(k));
const made = (id) => CS.mp.has(`client:${id}`);

// ── Asking for a sign-up link ────────────────────────────────────────────────
let [st, j] = await post('/api/signup/email-link', { email: '  Erin@Example.com ', source: 'facebook', campaign: 'spring' });
ok('a sign-up link is sent to the typed email', st === 200 && j.success === true && sent.length === 1 && sent[0].to === 'erin@example.com', `${st} ${JSON.stringify(j)} ${JSON.stringify(sent.map(m => m.to))}`);
ok('it comes from the Bytes website\'s own sender', sent[0]?.from === 'BytesFX <contact@bytesfx.test>', sent[0]?.from);
const signupLink = lastLink(), signupToken = tokenIn(signupLink);
ok('the link opens the onboarding page and carries only a token', /^https:\/\/web\.test\/onboarding\/\?email_token=[0-9a-f-]{36}$/.test(signupLink), signupLink);
ok('the email does not put the address in the link', !/erin|example\.com/i.test(signupLink));
ok('the link is kept for an hour', ttls[`email_link:${signupToken}`] === 3600, String(ttls[`email_link:${signupToken}`]));
ok('the email says what it is for and how long it lasts', /create your BytesFX chatbot/i.test(sent[0].subject) && /works once/i.test(sent[0].html) && /1 hour/i.test(sent[0].html) && /did not ask/i.test(sent[0].html), sent[0]?.subject);
ok('no em dash in the email', !/—/.test(sent[0].subject + sent[0].html));
for (const bad of ['', 'not-an-email', 'a@b', 'two@@x.com', null, 5, 'x'.repeat(300) + '@x.com']) {
  [st, j] = await post('/api/signup/email-link', { email: bad });
  if (st !== 400) ok(`a bad address is refused (${JSON.stringify(bad)?.slice(0, 20)})`, false, `${st}`);
}
ok('a bad address is refused and nothing is sent', sent.length === 1);

// ── Opening the link ─────────────────────────────────────────────────────────
// A mail scanner fetches the link: that is the onboarding page, on another server. Nothing here is
// used up by a GET, and the page's first call only looks.
[st, j] = await post('/api/email-link/check', { token: signupToken });
ok('looking at a link says what it is and shows the address masked', st === 200 && j.kind === 'signup' && j.email === 'er••@example.com', `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/email-link/check', { token: signupToken });
ok('looking does not use the link up', st === 200 && links() === 1, `${st}`);
[st, j] = await post('/api/email-link/check', { token: '11111111-2222-3333-4444-555555555555' });
ok('a made-up link is not found', st === 404, `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/signup/email-confirm', { token: signupToken });
ok('confirming needs the browser\'s nonce, and a refusal keeps the link', st === 400 && links() === 1, `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/auth/email-signin', { token: signupToken, nonce: nonce('a') });
ok('a sign-up link cannot be used to sign in', st === 401 && !j.sessionGrant && links() === 1, `${st} ${JSON.stringify(j)}`);

// ── Confirming, and the sign-up that follows ─────────────────────────────────
[st, j] = await post('/api/signup/email-confirm', { token: signupToken, nonce: nonce('e') });
ok('pressing the button confirms the email and hands back a proof', st === 200 && j.email === 'erin@example.com' && /^[0-9a-f-]{36}$/.test(j.signupProof || ''), `${st} ${JSON.stringify(j)}`);
ok('the ad tag the visitor arrived with comes back', j.source === 'facebook' && j.campaign === 'spring', JSON.stringify(j));
const erinProof = j.signupProof;
[st, j] = await post('/api/signup/email-confirm', { token: signupToken, nonce: nonce('e') });
ok('the link works once', st === 404 && !j.signupProof, `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/register', { clientId: 'erin-1234', signupProof: erinProof, settings: { companyName: 'Erin', website: 'erin.com' } });
ok('the proof signs up, linked to the confirmed email', st === 200 && OT.mp.get('email_client:erin@example.com') === 'erin-1234', `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/register-session', { setupToken: j.setupToken });
const [rs, rj] = await get(`/api/auth/redeem-grant?token=${j.sessionGrant}&nonce=${nonce('e')}`);
const [ms, me] = await get('/api/auth/me', { tok: rj.sessionToken });
ok('and the new client lands in their dashboard signed in', rs === 200 && ms === 200 && me.role === 'client' && me.clientId === 'erin-1234', `${rs} ${ms} ${JSON.stringify(me)}`);

// ── Signing in by link ───────────────────────────────────────────────────────
sent.length = 0;
[st, j] = await post('/api/auth/email-link', { email: 'ERIN@example.com' });
const signinLink = lastLink(), signinToken = tokenIn(signinLink);
ok('an owner is sent a sign-in link', st === 200 && j.success === true && sent.length === 1 && sent[0].to === 'erin@example.com' && /^https:\/\/web\.test\/dashboard\/\?email_signin=[0-9a-f-]{36}$/.test(signinLink), `${st} ${signinLink}`);
ok('the sign-in link is kept for 15 minutes', ttls[`email_link:${signinToken}`] === 900, String(ttls[`email_link:${signinToken}`]));
ok('the sign-in email says so', /sign-in link/i.test(sent[0].subject) && /15 minutes/i.test(sent[0].html) && !/—/.test(sent[0].subject + sent[0].html), sent[0]?.subject);
[st, j] = await post('/api/signup/email-confirm', { token: signinToken, nonce: nonce('a') });
ok('a sign-in link cannot be used to sign up', st === 404 && !j.signupProof && links() === 1, `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/auth/email-signin', { token: signinToken, nonce: nonce('s') });
ok('pressing the button hands back a grant', st === 200 && /^[0-9a-f-]{36}$/.test(j.sessionGrant || ''), `${st} ${JSON.stringify(j)}`);
const g = j.sessionGrant;
[st, j] = await get(`/api/auth/redeem-grant?token=${g}&nonce=${nonce('z')}`);
ok('another browser cannot use the grant', st === 401, `${st}`);
[st, j] = await post('/api/auth/email-signin', { token: signinToken, nonce: nonce('s') });
ok('the sign-in link works once', st === 401 && !j.sessionGrant, `${st} ${JSON.stringify(j)}`);
// a second link, redeemed properly this time
[st, j] = await post('/api/auth/email-link', { email: 'erin@example.com' });
[st, j] = await post('/api/auth/email-signin', { token: tokenIn(lastLink()), nonce: nonce('s') });
[st, j] = await get(`/api/auth/redeem-grant?token=${j.sessionGrant}&nonce=${nonce('s')}`);
const [, me2] = await get('/api/auth/me', { tok: j.sessionToken });
ok('the browser that pressed the button is signed in to its own client', me2.role === 'client' && me2.clientId === 'erin-1234', JSON.stringify(me2));

// ── Who gets no sign-in link ─────────────────────────────────────────────────
// An address with no chatbot gets the same reply on the page; what differs goes to its inbox, which
// is told no chatbot uses it (the owner's choice, 2 Dec 2026): someone who typed the wrong address
// is not left waiting for a link that never comes.
sent.length = 0;
let linksBefore = links();
[st, j] = await post('/api/auth/email-link', { email: 'Stranger@example.com' });
ok('an address with no chatbot gets the same reply', st === 200 && j.success === true, `${st} ${JSON.stringify(j)}`);
ok('  and its inbox is told that no chatbot uses it', sent.length === 1 && sent[0].to === 'stranger@example.com' && /sign-in request/i.test((sent[0]?.subject || '')) && /no chatbot uses this address/i.test((sent[0]?.html || '')) && /the email address you signed up with/i.test((sent[0]?.html || '')), `${sent.length} ${sent[0]?.subject}`);
ok('  from the Bytes website\'s own sender', sent[0]?.from === 'BytesFX <contact@bytesfx.test>', sent[0]?.from);
ok('  with a way to start for free, on the onboarding page', lastLink() === 'https://web.test/onboarding/' && /Start for free/.test((sent[0]?.html || '')) && /create one for free/i.test((sent[0]?.html || '')), lastLink());
ok('  no link that signs in or signs up, and none is kept', !/email_signin=|email_token=/.test((sent[0]?.html || '')) && links() === linksBefore, `${links()} vs ${linksBefore}`);
ok('  and it says what to do if it was not asked for, with no em dash', /did not ask/i.test((sent[0]?.html || '')) && !/—/.test((sent[0]?.subject || '') + (sent[0]?.html || '')));
// Another spelling of a mailbox that has signed up (a deleted client's, on Gmail, where tags and dots
// reach one inbox): it cannot start a second trial, so its email does not offer one.
OT.mp.set('email_used:fay@gmail.com', JSON.stringify({ email: 'fay@gmail.com', clientId: 'fay-0000', at: 1 }));
anHourLater(); sent.length = 0;
[st, j] = await post('/api/auth/email-link', { email: 'f.ay+shop@gmail.com' });
ok('another spelling of a used mailbox gets the same reply and the email', st === 200 && j.success === true && sent.length === 1 && sent[0].to === 'f.ay+shop@gmail.com' && /no chatbot uses this address/i.test((sent[0]?.html || '')), `${st} ${sent.length}`);
ok('  without the free-trial offer', !/for free/i.test((sent[0]?.html || '')) && !/href=/.test((sent[0]?.html || '')), sent[0]?.html);
// The mail service is down: the page still gets the same reply
mailWorks = false; sent.length = 0;
[st, j] = await post('/api/auth/email-link', { email: 'stranger2@example.com' });
ok('when that email cannot be sent the reply is the same', st === 200 && j.success === true && sent.length === 0, `${st} ${JSON.stringify(j)}`);
mailWorks = true;
// The agency's own and the house addresses are not clients and cannot sign in to a dashboard at all:
// they are told no chatbot uses them, with no free trial (they cannot sign up either)
OT.mp.set('email_client:demo@agency.test', 'agency_demo');
OT.mp.set('email_client:site@bytesfx.test', 'default');
sent.length = 0; linksBefore = links();
[st, j] = await post('/api/auth/email-link', { email: 'demo@agency.test' });
const [st2] = await post('/api/auth/email-link', { email: 'site@bytesfx.test' });
ok('the agency\'s own and the house addresses get the same reply', st === 200 && st2 === 200 && j.success === true, `${st} ${st2}`);
ok('  and the no-chatbot email, without the free trial and with no link', sent.length === 2 && sent.every(m => /no chatbot uses this address/i.test(m.html) && !/for free|href=/i.test(m.html)) && links() === linksBefore, `${sent.length} ${sent.map(m => m.to)}`);
// An admin signs in with Google or LinkedIn and 2FA, never by link. Its inbox gets exactly the email a
// used address gets, so nothing in it marks the address as an admin's (the owner's choice, 2 Dec
// 2026); the page gets the same reply.
OT.mp.set('email_client:boss@bytesfx.com', 'agency_demo');
sent.length = 0; linksBefore = links();
[st, j] = await post('/api/auth/email-link', { email: 'Boss@bytesfx.com' });
ok('an admin address gets the same reply', st === 200 && j.success === true, `${st} ${JSON.stringify(j)}`);
ok('  and is never sent a sign-in link: no link is made', links() === linksBefore && !/email_signin=|email_token=|href=/.test(sent[0]?.html || ''), `${links()} vs ${linksBefore}`);
const usedMail = await (async () => { const at = sent.length; await post('/api/auth/email-link', { email: 'fay+admincheck@gmail.com' }); return sent.splice(at)[0]; })();
ok('  its email is the one a used address gets, word for word', sent.length === 1 && sent[0].to === 'boss@bytesfx.com' && sent[0].subject === usedMail?.subject && sent[0].html === usedMail?.html, `${sent.length} ${sent[0]?.subject}`);
ok('  with nothing that says admin', !/admin|authenticator|two-factor|2FA/i.test((sent[0]?.subject || '') + (sent[0]?.html || '')));
mailWorks = false;
[st, j] = await post('/api/auth/email-link', { email: 'boss@bytesfx.com' });
ok('  when it cannot be sent the reply is the same', st === 200 && j.success === true, `${st} ${JSON.stringify(j)}`);
mailWorks = true;
// Nor is it sent a sign-up link. Its inbox gets the notice a used address gets on the sign-up page,
// word for word, so its reply waits for a send as every other reply does: neither how fast the reply
// comes nor a mail fault tells an admin address from any other.
anHourLater(); sent.length = 0; linksBefore = links();
await post('/api/signup/email-link', { email: 'fay+signupcheck@gmail.com' });
const usedSignupMail = sent.shift();
[st, j] = await post('/api/signup/email-link', { email: 'boss@bytesfx.com' });
ok('nor a sign-up link: the reply is the same and no link is made', st === 200 && j.success === true && links() === linksBefore, `${st} ${JSON.stringify(j)} ${links()} vs ${linksBefore}`);
ok('  its email is the notice a used address gets there, word for word', sent.length === 1 && sent[0].to === 'boss@bytesfx.com' && /already been used/i.test(usedSignupMail?.html || '') && sent[0].subject === usedSignupMail.subject && sent[0].html === usedSignupMail.html, `${sent.length} ${sent[0]?.subject}`);
ok('  with no link and nothing that says admin', sent.length === 1 && !/email_signin=|email_token=|href=/.test(sent[0].html) && !/admin|authenticator|two-factor|2FA/i.test(sent[0].subject + sent[0].html), `${sent.length}`);
mailWorks = false;
[st, j] = await post('/api/signup/email-link', { email: 'boss@bytesfx.com' });
ok('  when it cannot be sent the page is told, as for any other address', st === 502 && /could not send/i.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
mailWorks = true;
// a link made for an owner who is then made an admin must not sign them in
OT.mp.set('email_link:99999999-2222-3333-4444-555555555555', JSON.stringify({ kind: 'signin', email: 'boss@bytesfx.com' }));
[st, j] = await post('/api/auth/email-signin', { token: '99999999-2222-3333-4444-555555555555', nonce: nonce('b') });
ok('a sign-in link for an admin address starts no session', st === 401 && !j.sessionGrant, `${st} ${JSON.stringify(j)}`);

// ── An address that already has a chatbot asks to sign up ────────────────────
anHourLater(); sent.length = 0;
[st, j] = await post('/api/signup/email-link', { email: 'erin@example.com' });
ok('the reply is the same, and the email is a sign-in link', st === 200 && j.success === true && sent.length === 1 && /email_signin=/.test(lastLink()) && /sign-in link/i.test(sent[0].subject), `${st} ${JSON.stringify(j)} ${lastLink()}`);

// ── Limits ───────────────────────────────────────────────────────────────────
anHourLater(); sent.length = 0;
const codes = [];
for (let i = 0; i < 5; i++) codes.push((await post('/api/signup/email-link', { email: 'flood@example.com' }))[0]);
ok('one address is sent three links an hour, whatever network asks', codes.join() === '200,200,200,429,429' && sent.length === 3, `${codes.join()} sent ${sent.length}`);
sent.length = 0; codes.length = 0;
for (let i = 0; i < 7; i++) codes.push((await post('/api/signup/email-link', { email: `net${i}@example.com` }, { ip: '10.9.9.9' }))[0]);
ok('one network is sent five links an hour, whatever the address', codes.join() === '200,200,200,200,200,429,429' && sent.length === 5, `${codes.join()} sent ${sent.length}`);
sent.length = 0; codes.length = 0;
for (let i = 0; i < 4; i++) codes.push((await post('/api/auth/email-link', { email: 'erin@example.com' }))[0]);
codes.push((await post('/api/signup/email-link', { email: 'erin@example.com' }))[0]);
ok('sign-in and sign-up links share one address limit', codes.join() === '200,200,200,429,429' && sent.length === 3, `${codes.join()} sent ${sent.length}`);
anHourLater();

// ── The mail service is down ─────────────────────────────────────────────────
mailWorks = false; sent.length = 0;
const before = links();
[st, j] = await post('/api/signup/email-link', { email: 'gina@example.com' });
ok('the page is told when the sign-up email could not be sent', st === 502 && /could not send/i.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
ok('and no link is left behind', links() === before, `${links()} vs ${before}`);
mailWorks = true;

// ── A Facebook sign-in ───────────────────────────────────────────────────────
const signIn = async (provider, user, n) => {
  who = user;
  const start = await call('GET', `/api/auth/${provider}?n=${n}`);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const back = await call('GET', `/api/auth/${provider}/callback?code=c&state=${encodeURIComponent(state)}`);
  const token = new URL(back.headers.get('location')).searchParams.get('social_token');
  return (await get(`/api/auth/exchange?token=${token}&nonce=${n}`))[1];
};
const fb = await signIn('facebook', { id: 'fb1', email: 'hana@example.com', name: 'Hana' }, nonce('f'));
ok('a Facebook sign-in hands back the email and no proof', fb.email === 'hana@example.com' && fb.provider === 'facebook' && !fb.signupProof, JSON.stringify(fb));
const gg = await signIn('google', { id: 'g9', email: 'ivan@example.com', verified_email: true, name: 'Ivan' }, nonce('g'));
ok('a Google sign-in hands back the email and no proof either', gg.email === 'ivan@example.com' && gg.name === 'Ivan' && !gg.signupProof && ![...OT.mp.keys()].some(k => k.startsWith('signup_proof:')), JSON.stringify(gg));
sent.length = 0;
[st, j] = await post('/api/signup/email-link', { email: fb.email });
[st, j] = await post('/api/signup/email-confirm', { token: tokenIn(lastLink()), nonce: nonce('f') });
[st, j] = await post('/api/register', { clientId: 'hana-1234', signupProof: j.signupProof, settings: { companyName: 'Hana', website: 'hana.com' } });
ok('the Facebook email signs up once its link is confirmed', st === 200 && OT.mp.get('email_client:hana@example.com') === 'hana-1234', `${st} ${JSON.stringify(j)}`);
ok('one person, one user record: the confirmed email joins the Facebook sign-in', db.prepare("SELECT COUNT(*) n FROM users WHERE email = 'hana@example.com'").get().n === 1);

// ── A link for an address that got a chatbot in the meantime ─────────────────
[st, j] = await post('/api/signup/email-link', { email: 'jo@example.com' });
const joToken = tokenIn(lastLink());
OT.mp.set('email_client:jo@example.com', 'jo-0001');
[st, j] = await post('/api/signup/email-confirm', { token: joToken, nonce: nonce('j') });
ok('a sign-up link for an address that now has a chatbot gives no proof', st === 409 && j.hasSetup === true && !j.signupProof, `${st} ${JSON.stringify(j)}`);
ok('nothing above created a client it should not have', !made('typed-1234') && [...CS.mp.keys()].sort().join() === 'client:erin-1234,client:hana-1234', [...CS.mp.keys()].sort().join());

// ── The hourly limit counts a mailbox, not a spelling ────────────────────────
// Gmail delivers every one of these to one inbox, so they share one count of three an hour.
anHourLater();
const spellings = [];
for (const e of ['lim@gmail.com', 'lim+1@gmail.com', 'l.im+2@gmail.com', 'lim+3@googlemail.com']) spellings.push((await post('/api/auth/email-link', { email: e }))[0]);
ok('four spellings of one mailbox get three emails', spellings.join() === '200,200,200,429', spellings.join());
// Elsewhere a tag may be another mailbox, but this count still treats tags as one: at worst a few people
// share a limit, and nobody's inbox can be flooded through +1, +2, +3.
anHourLater();
const tags = [];
for (const e of ['cap@corp.test', 'cap+1@corp.test', 'cap+2@corp.test', 'cap+3@corp.test']) tags.push((await post('/api/auth/email-link', { email: e }))[0]);
ok('on any domain, four tags of one address still get three emails', tags.join() === '200,200,200,429', tags.join());

// ── A Facebook sign-in is not proof of an email, and makes no user record ────
// Facebook does not say whether an account's email is confirmed, so the address could be anyone's.
// One provider sign-in, as the browser makes it. Returns where the callback sent the browser.
const callback = async (provider, user, n, dest = '') => {
  who = user;
  const start = await call('GET', `/api/auth/${provider}?n=${n}${dest === 'dashboard' ? '&redirect=dashboard' : ''}`);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  return (await call('GET', `/api/auth/${provider}/callback?code=c&state=${encodeURIComponent(state)}`)).headers.get('location') || '';
};
const usersOf = (provider) => db.prepare('SELECT COUNT(*) n FROM users WHERE provider = ?').get(provider).n;
anHourLater(); sent.length = 0;
await post('/api/signup/email-link', { email: 'fay@example.com' });
await post('/api/signup/email-confirm', { token: tokenIn(lastLink()), nonce: nonce('c') });   // fay@example.com now has a user record
let back = await callback('facebook', { id: 'f1', name: 'Fay', email: 'fay@example.com' }, nonce('d'));
ok('a Facebook sign-in for an address that already has a user record does not fail', /social_token=/.test(back) && !back.includes('social_error'), back);
let fbUsers = usersOf('facebook');
back = await callback('facebook', { id: 'f5', name: 'Fern', email: 'fern@example.com' }, nonce('h'));
ok('a Facebook sign-in makes no user record', /social_token=/.test(back) && usersOf('facebook') === fbUsers && !db.prepare("SELECT 1 FROM users WHERE email = 'fern@example.com'").get(), `${back} ${usersOf('facebook')} vs ${fbUsers}`);
[st, j] = await get(`/api/auth/exchange?token=${new URL(back).searchParams.get('social_token')}&nonce=${nonce('h')}`);
ok('  and still fills the name and email in on the sign-up page', st === 200 && j.email === 'fern@example.com' && j.name === 'Fern' && j.provider === 'facebook', `${st} ${JSON.stringify(j)}`);
let gUsers = usersOf('google');
back = await callback('google', { id: 'g20', name: 'Gus', email: 'gus@example.com', verified_email: false }, nonce('i'));
ok('nor does a Google sign-in whose email Google has not confirmed', /social_token=/.test(back) && usersOf('google') === gUsers, `${back} ${usersOf('google')} vs ${gUsers}`);
back = await callback('google', { id: 'g21', name: 'Gia', email: 'gia@example.com', verified_email: true }, nonce('k'));
ok('a Google sign-in with a confirmed email still makes one', usersOf('google') === gUsers + 1, `${usersOf('google')} vs ${gUsers}`);

// ── A Facebook owner signing in to the dashboard is sent a sign-in link ──────
// The provider alone gives no session (above), so the sign-in is finished by a link to the address
// on the Facebook account. Whoever holds that mailbox is the owner.
OT.mp.set('email_client:fbowner@example.com', 'fbo-1234');
anHourLater(); sent.length = 0;
back = await callback('facebook', { id: 'f2', name: 'Flo', email: 'FbOwner@example.com' }, nonce('e'), 'dashboard');
let to = new URL(back);
ok('a Facebook owner gets no session from the provider', to.searchParams.get('signin') === 'link_sent' && !to.search.includes('session_grant') && !/fbowner/i.test(back), back);
ok('  and is sent a sign-in link at the address on the Facebook account', sent.length === 1 && sent[0].to === 'fbowner@example.com' && /email_signin=/.test(lastLink()), `${sent.length} ${sent[0]?.to} ${lastLink()}`);
const noticeToken = to.searchParams.get('notice');
[st, j] = await get(`/api/auth/exchange?token=${noticeToken}&nonce=${nonce('x')}`);
ok('another browser cannot read where the link went', st === 401 && !j.email, `${st} ${JSON.stringify(j)}`);
OT.mp.set('email_client:fbowner2@example.com', 'fbo-5678');
db.exec("INSERT INTO crm_settings (client_id) VALUES ('fbo-5678')");
back = await callback('facebook', { id: 'f6', name: 'Fox', email: 'fbowner2@example.com' }, nonce('m'), 'dashboard');
[st, j] = await get(`/api/auth/exchange?token=${new URL(back).searchParams.get('notice')}&nonce=${nonce('m')}`);
ok('the notice can show where the link went', st === 200 && j.email === 'fbowner2@example.com' && j.provider === 'facebook', `${st} ${JSON.stringify(j)}`);
ok('  and that is kept for five minutes', ttls[`exchange:${new URL(back).searchParams.get('notice')}`] === 300, String(ttls[`exchange:${new URL(back).searchParams.get('notice')}`]));
[st, j] = await post('/api/auth/email-signin', { token: tokenIn(lastLink()), nonce: nonce('m') });
[st, j] = await get(`/api/auth/redeem-grant?token=${j.sessionGrant}&nonce=${nonce('m')}`);
const [, fbMe] = await get('/api/auth/me', { tok: j.sessionToken });
ok('the link signs the owner in to their own dashboard', fbMe.role === 'client' && fbMe.clientId === 'fbo-5678', JSON.stringify(fbMe));
// The same limit as any other link: three an hour to one mailbox, and the reply does not change
sent.length = 0;
const fbTries = [];
for (let i = 0; i < 3; i++) fbTries.push(new URL(await callback('facebook', { id: 'f2', name: 'Flo', email: 'fbowner@example.com' }, nonce('e'), 'dashboard')).searchParams.get('signin'));
ok('a fourth Facebook sign-in in the hour gets the same reply and no email', fbTries.join() === 'link_sent,link_sent,link_sent' && sent.length === 2, `${fbTries.join()} sent ${sent.length}`);
mailWorks = false;
anHourLater();
back = await callback('facebook', { id: 'f2', name: 'Flo', email: 'fbowner@example.com' }, nonce('e'), 'dashboard');
ok('the reply is the same when the email could not be sent', new URL(back).searchParams.get('signin') === 'link_sent', back);
mailWorks = true;
// Who this does not change
OT.mp.set('email_client:gowner@example.com', 'go-1234');
back = await callback('google', { id: 'g30', email: 'gowner@example.com', verified_email: true, name: 'Go' }, nonce('n'), 'dashboard');
ok('a Google owner with a confirmed email still gets a session at once', back.includes('session_grant='), back);
back = await callback('google', { id: 'g31', email: 'gnew@example.com', verified_email: true, name: 'New' }, nonce('r'), 'dashboard');
ok('a new Google account with a confirmed email still gets the free-trial offer', /social_error=not_authorized&signup_token=[0-9a-f-]{36}$/.test(back), back);

// ── An unconfirmed email is never told whether it has a chatbot ──────────────
// The address on such a sign-in could be anyone's. Whatever we know about it, the browser gets the
// same reply, and what differs goes to the mailbox: an owner's sign-in link, a new address's
// sign-up link, or nothing.
const shape = (url) => { const u = new URL(url); return [...u.searchParams.keys()].sort().join() + ' ' + (u.searchParams.get('signin') || u.searchParams.get('social_error')); };
anHourLater(); sent.length = 0;
const ownerBack = await callback('facebook', { id: 'f2', name: 'Flo', email: 'fbowner@example.com' }, nonce('e'), 'dashboard');
const newBack = await callback('facebook', { id: 'f3', name: 'Nobody', email: 'nobody@example.com' }, nonce('p'), 'dashboard');
ok('a Facebook account with no chatbot gets the same reply as an owner', shape(newBack) === shape(ownerBack) && shape(newBack) === 'notice,signin link_sent', `${shape(newBack)} vs ${shape(ownerBack)}`);
ok('  and is sent the sign-up link', sent.length === 2 && sent[1].to === 'nobody@example.com' && /email_token=/.test(lastLink()), `${sent.length} ${sent[1]?.to} ${lastLink()}`);
[st, j] = await post('/api/signup/email-confirm', { token: tokenIn(lastLink()), nonce: nonce('p') });
ok('  which proves the address as any sign-up link does', st === 200 && !!j.signupProof, `${st} ${JSON.stringify(j)}`);
[st, j] = await get(`/api/auth/exchange?token=${new URL(ownerBack).searchParams.get('notice')}&nonce=${nonce('e')}`);
const ownerNotice = j;
[st, j] = await get(`/api/auth/exchange?token=${new URL(newBack).searchParams.get('notice')}&nonce=${nonce('p')}`);
ok('the notice says the same for both', ownerNotice.hasSetup === false && j.hasSetup === false && j.email === 'nobody@example.com', `${JSON.stringify(ownerNotice)} ${JSON.stringify(j)}`);
sent.length = 0;
back = await callback('facebook', { id: 'f4', name: 'Boss', email: 'boss@bytesfx.com' }, nonce('q'), 'dashboard');
ok('an admin address on a Facebook account gets the same reply and no session', shape(back) === shape(ownerBack) && !back.includes('session_grant'), back);
// The "Check your email" notice is always followed by an email. An admin's is the one a used address
// gets (as on the sign-in screen's link request), so nothing in it marks the address as an admin's.
const sameAsUsed = (to) => sent.length === 1 && sent[0].to === to && sent[0].subject === usedMail?.subject && sent[0].html === usedMail?.html && !/email_signin=|email_token=|href=/.test(sent[0].html);
ok('  and is sent the email a used address gets, word for word, with no link', sameAsUsed('boss@bytesfx.com'), `${sent.length} ${sent[0]?.to} ${sent[0]?.subject}`);
ok('  with nothing that says admin', !/admin|authenticator|two-factor|2FA/i.test((sent[0]?.subject || '') + (sent[0]?.html || '')));
OT.mp.delete('email_client:hana@example.com');   // hana signed up above; her chatbot is gone, the address stays used
sent.length = 0;
back = await callback('facebook', { id: 'fb1', name: 'Hana', email: 'hana@example.com' }, nonce('s'), 'dashboard');
ok('an address that was used before gets the same reply', shape(back) === shape(ownerBack), back);
ok('  and is told no chatbot uses it, with no link and no free trial', sameAsUsed('hana@example.com'), `${sent.length} ${sent[0]?.to} ${sent[0]?.subject}`);
sent.length = 0;
back = await callback('google', { id: 'g32', email: 'gowner@example.com', verified_email: false, name: 'Go' }, nonce('t'), 'dashboard');
ok('a Google owner whose email Google has not confirmed is sent a sign-in link too', shape(back) === shape(ownerBack) && sent.length === 1 && sent[0].to === 'gowner@example.com' && /email_signin=/.test(lastLink()), `${back} ${sent.length}`);
back = await callback('facebook', { id: 'f7', name: 'No Email' }, nonce('u'), 'dashboard');
ok('a Facebook account with no email is told there is no chatbot', back.endsWith('social_error=not_authorized'), back);
// The sign-up page: the same sign-in is not sent on to the dashboard
back = await callback('facebook', { id: 'f2', name: 'Flo', email: 'fbowner@example.com' }, nonce('v'));
[st, j] = await get(`/api/auth/exchange?token=${new URL(back).searchParams.get('social_token')}&nonce=${nonce('v')}`);
ok('on the sign-up page a Facebook sign-in is not told the address has a chatbot', st === 200 && j.hasSetup === false && j.email === 'fbowner@example.com', `${st} ${JSON.stringify(j)}`);
back = await callback('google', { id: 'g30', email: 'gowner@example.com', verified_email: true, name: 'Go' }, nonce('w'));
[st, j] = await get(`/api/auth/exchange?token=${new URL(back).searchParams.get('social_token')}&nonce=${nonce('w')}`);
ok('  and a Google owner with a confirmed email still is', st === 200 && j.hasSetup === true, `${st} ${JSON.stringify(j)}`);
