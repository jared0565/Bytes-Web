// A sign-up may only link an email that its owner has just confirmed by the link we sent to it.
//
// /api/register used to take the owner's email from the request and link it to the new client. That
// link is what a later dashboard sign-in trusts, so anyone could create a client under someone else's
// email: the real owner of that address would then land in a stranger's client, and could no longer
// sign up themselves. The typed email was never checked.
//
// Now confirming the emailed link hands the onboarding page a proof, kept on the server and usable
// once, and the sign-up takes the email from that proof and from nowhere else. A Google, Facebook
// or LinkedIn sign-in gives no proof: it only fills the address in (see once.mjs).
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
const env = { DB: { prepare: prep }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: OT, CLIENT_SETTINGS: CS,
  GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', FRONTEND_ONBOARDING_URL: 'https://d/onboarding/', FRONTEND_DASHBOARD_URL: 'https://d/dashboard/' };
OT.mp.set('mail:default', JSON.stringify({ provider: 'resend', apiKey: 'test-key', fromEmail: 'contact@bytesfx.test', fromName: 'BytesFX' }));
let gUser = {}, lastMail = '';
// Google and the mail service, played here. The website lookup gets no answer, which lets every address through.
globalThis.fetch = async (u, opt = {}) => { u = String(u); if (u.includes('dns-query')) throw new Error('no DNS in this suite');
  if (u.startsWith('https://api.resend.com/')) { lastMail = JSON.parse(opt.body).html; return new Response('{}'); }
  return u.includes('token') ? new Response(JSON.stringify({ access_token: 'a' })) : new Response(JSON.stringify(gUser)); };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0;
const get = (path) => mod.__app.fetch(new Request('http://x' + path, { headers: { 'CF-Connecting-IP': `10.2.0.${++ip}` } }), env, { waitUntil() {} });
const post = async (path, body) => { const r = await mod.__app.fetch(new Request('http://x' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.3.0.${++ip}` }, body: JSON.stringify(body) }), env, { waitUntil() {} }); return [r.status, await r.json().catch(() => ({}))]; };
let seq = 0;
// One Google sign-in from the onboarding page, as the browser makes it. Returns what the exchange gave.
async function signIn(user) {
  gUser = user;
  const n = `n${String(++seq).padStart(3, '0')}${'a'.repeat(28)}`;
  const start = await get(`/api/auth/google?n=${n}`);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const back = await get(`/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);
  const token = new URL(back.headers.get('location')).searchParams.get('social_token');
  return (await get(`/api/auth/exchange?token=${token}&nonce=${n}`)).json();
}
// One email confirmed by its link, as the onboarding page does it. Returns what the confirm gave.
async function confirm(email) {
  await post('/api/signup/email-link', { email });
  const token = new URL(lastMail.match(/href="([^"]+)"/)[1]).searchParams.get('email_token');
  return (await post('/api/signup/email-confirm', { token, nonce: 'c'.repeat(32) }))[1];
}
const links = () => [...OT.mp.keys()].filter(k => k.startsWith('email_client:')).sort().join();
const site = (name) => ({ companyName: name, website: `${name}.com` });

// ── What a confirmed email hands back, and what a sign-in does not ───────────
let me = await confirm('Ferdy@Example.com');
const stored = JSON.parse(OT.mp.get(`signup_proof:${me.signupProof}`) || 'null');
ok('a confirmed email hands the page a proof of it', /^[0-9a-f-]{36}$/.test(me.signupProof || '') && stored?.email === 'ferdy@example.com', JSON.stringify({ me, stored }));
ok('the proof is kept for 30 minutes', ttls[`signup_proof:${me.signupProof}`] === 1800, String(ttls[`signup_proof:${me.signupProof}`]));
const proofs = () => [...OT.mp.keys()].filter(k => k.startsWith('signup_proof:')).length;
const sure = await signIn({ id: 'g1', email: 'gina@example.com', verified_email: true, name: 'Gina' });
ok('a Google sign-in with a confirmed email gets no proof', !sure.signupProof && sure.email === 'gina@example.com' && proofs() === 1, JSON.stringify(sure));
const unsure = await signIn({ id: 'g2', email: 'maybe@example.com', verified_email: false, name: 'Maybe' });
ok('an email the provider has not confirmed gets no proof', !unsure.signupProof && unsure.email === 'maybe@example.com' && proofs() === 1, JSON.stringify(unsure));
const none = await signIn({ id: 'g3', name: 'No Email' });
ok('a sign-in with no email gets no proof', !none.signupProof && proofs() === 1, JSON.stringify(none));

// ── A sign-up needs the proof ────────────────────────────────────────────────
let [st, j] = await post('/api/register', { clientId: 'typed-1234', ownerEmail: 'victim@bank.com', settings: site('typed') });
ok('a sign-up with only a typed email is refused', st === 401 && j.needsSignIn === true, `${st} ${JSON.stringify(j)}`);
ok('and it creates nothing', !CS.mp.has('client:typed-1234') && !links() && !db.prepare("SELECT 1 FROM crm_settings WHERE client_id = 'typed-1234'").get(), `${links()}`);
[st, j] = await post('/api/register', { clientId: 'made-up-1234', signupProof: '11111111-2222-3333-4444-555555555555', settings: site('madeup') });
ok('a made-up proof is refused', st === 401 && j.needsSignIn === true && !CS.mp.has('client:made-up-1234'), `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/register', { clientId: 'odd-1234', signupProof: 'totp:secret', settings: site('odd') });
ok('a proof that is not one of ours is refused', st === 401 && !CS.mp.has('client:odd-1234'), `${st} ${JSON.stringify(j)}`);

// ── The email comes from the proof, whatever the request says ────────────────
[st, j] = await post('/api/register', { clientId: 'ferdy-1234', signupProof: me.signupProof, ownerEmail: 'victim@bank.com', settings: { companyName: 'Ferdy' } });
ok('a sign-up that fails for another reason does not use the proof up', st === 400 && j.field === 'website' && OT.mp.has(`signup_proof:${me.signupProof}`), `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/register', { clientId: 'ferdy-1234', signupProof: me.signupProof, ownerEmail: 'victim@bank.com', settings: site('ferdy') });
ok('a sign-up with a proof works', st === 200 && !!j.setupToken, `${st} ${JSON.stringify(j)}`);
ok('the client is linked to the proven email only', links() === 'email_client:ferdy@example.com' && OT.mp.get('email_client:ferdy@example.com') === 'ferdy-1234', links());
ok('lead alerts go to the proven email', JSON.parse(CS.mp.get('client:ferdy-1234')).alertEmail === 'ferdy@example.com', CS.mp.get('client:ferdy-1234'));
ok('the trial length it reports is the plan\'s', j.trialDaysLeft === Math.round((j.trialEndsAt - Date.now()) / 86400e3), `${j.trialDaysLeft} vs ${(j.trialEndsAt - Date.now()) / 86400e3}`);
const firstToken = j.setupToken;

// ── A proof works once ───────────────────────────────────────────────────────
ok('the proof is gone after the sign-up', !OT.mp.has(`signup_proof:${me.signupProof}`));
[st, j] = await post('/api/register', { clientId: 'again-1234', signupProof: me.signupProof, settings: site('again') });
ok('the same proof cannot create a second client', st === 401 && !CS.mp.has('client:again-1234'), `${st} ${JSON.stringify(j)}`);
// (a proof for an address that has a chatbot can no longer be asked for; this one is as an older one would be)
OT.mp.set('signup_proof:22222222-2222-4222-8222-222222222222', JSON.stringify({ email: 'ferdy@example.com' }));
[st, j] = await post('/api/register', { clientId: 'second-1234', signupProof: '22222222-2222-4222-8222-222222222222', settings: site('second') });
ok('an email that already has a chatbot is still sent to the dashboard', st === 409 && j.hasSetup === true && !CS.mp.has('client:second-1234'), `${st} ${JSON.stringify(j)}`);

// ── The setup token works once ───────────────────────────────────────────────
ok('it is kept for an hour, not a day', ttls[`setup:${firstToken}`] === 3600, String(ttls[`setup:${firstToken}`]));
[st, j] = await post('/api/register-session', { setupToken: firstToken });
ok('the setup token ends the sign-up', st === 200 && j.success === true, `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/register-session', { setupToken: firstToken });
ok('and cannot be used a second time', st === 401 && !j.sessionGrant, `${st} ${JSON.stringify(j)}`);

// ── Whether an email has a chatbot is told only to its own sign-in ───────────
// There used to be a public route that answered this for any address anyone typed.
OT.mp.set('email_client:owner@x.com', 'own-1234');
const owner = await signIn({ id: 'g7', email: 'Owner@x.com', verified_email: true, name: 'Owner' });
ok('the exchange reports an existing chatbot', owner.hasSetup === true, JSON.stringify(owner));
const fresh = await signIn({ id: 'g8', email: 'new@x.com', verified_email: true, name: 'New' });
ok('the exchange reports a new address as new', fresh.hasSetup === false, JSON.stringify(fresh));
ok('a sign-in with no email is reported as new', (await signIn({ id: 'g9', name: 'No Email' })).hasSetup === false);
// A sign-in whose email the provider has not confirmed could carry anyone's address: it is told nothing
const notOwner = await signIn({ id: 'g10', email: 'owner@x.com', verified_email: false, name: 'Not Owner' });
ok('an email the provider has not confirmed is not told whether it has a chatbot', notOwner.hasSetup === false && notOwner.email === 'owner@x.com', JSON.stringify(notOwner));
ok('check-setup is gone', (await get('/api/check-setup?email=owner@x.com')).status === 404);
// The sign-up page stopped calling this route when the install and fine-tune steps moved to the dashboard
ok('register-settings is gone', (await post('/api/register-settings', { setupToken: 'x', settings: {} }))[0] === 404);
