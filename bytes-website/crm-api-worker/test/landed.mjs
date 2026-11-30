// Someone who has just signed up lands in their dashboard signed in.
//
// Confirming the email on the onboarding page proved it but never started a dashboard session, so the
// last step of onboarding sent the new client to the sign-in screen to sign in a second time. The
// end of a sign-up now hands the page the same short-lived grant a dashboard sign-in ends with.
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
const env = { DB: { prepare: prep, batch: async s => Promise.all(s.map(x => x.run())) }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: OT, CLIENT_SETTINGS: CS,
  GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', FRONTEND_ONBOARDING_URL: 'https://d/onboarding/', FRONTEND_DASHBOARD_URL: 'https://d/dashboard/' };
OT.mp.set('mail:default', JSON.stringify({ provider: 'resend', apiKey: 'test-key', fromEmail: 'contact@bytesfx.test', fromName: 'BytesFX' }));
// The mail service, played here: it keeps the newest email. The website lookup gets no answer,
// which lets every address through.
let lastMail = '';
globalThis.fetch = async (u, opt = {}) => { u = String(u); if (u.includes('dns-query')) throw new Error('no DNS in this suite');
  if (u.startsWith('https://api.resend.com/')) { lastMail = JSON.parse(opt.body).html; return new Response('{}'); }
  throw new Error(`unexpected call to ${u}`); };
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0;
const call = async (method, path, body, tok) => { const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.5.0.${++ip}` }; if (tok) h.Authorization = 'Bearer ' + tok;
  return mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} }); };
const get = async (path, tok) => { const r = await call('GET', path, null, tok); return [r.status, await r.json().catch(() => ({}))]; };
const post = async (path, body) => { const r = await call('POST', path, body); return [r.status, await r.json().catch(() => ({}))]; };
let seq = 0;
// One email confirmed by its link from the onboarding page, then the sign-up itself. Returns the
// browser's nonce and what the sign-up answered.
async function signUp(user, clientId) {
  const nonce = `n${String(++seq).padStart(3, '0')}${'a'.repeat(28)}`;
  await post('/api/signup/email-link', { email: user.email });
  const token = new URL(lastMail.match(/href="([^"]+)"/)[1]).searchParams.get('email_token');
  const [, me] = await post('/api/signup/email-confirm', { token, nonce });
  const [st, reg] = await post('/api/register', { clientId, signupProof: me.signupProof, settings: { companyName: clientId, website: `${clientId}.com` } });
  return { nonce, st, reg };
}
const grants = () => [...OT.mp.keys()].filter(k => k.startsWith('session_grant:')).length;

// ── Finishing the last step ──────────────────────────────────────────────────
const a = await signUp({ id: 'g1', email: 'anna@example.com', verified_email: true, name: 'Anna' }, 'anna-1234');
ok('(the sign-up worked)', a.st === 200 && !!a.reg.setupToken, `${a.st} ${JSON.stringify(a.reg)}`);
ok('creating the chatbot alone starts no session', grants() === 0 && !a.reg.sessionGrant && !a.reg.sessionToken, JSON.stringify(a.reg));
let [st, j] = await post('/api/register-settings', { setupToken: a.reg.setupToken, settings: { systemPrompt: 'Be kind' } });
ok('the last step hands back a grant', st === 200 && /^[0-9a-f-]{36}$/.test(j.sessionGrant || ''), `${st} ${JSON.stringify(j)}`);
ok('the grant lasts two minutes', ttls[`session_grant:${j.sessionGrant}`] === 120, String(ttls[`session_grant:${j.sessionGrant}`]));
const grantA = j.sessionGrant;
[st, j] = await get(`/api/auth/redeem-grant?token=${grantA}&nonce=${'b'.repeat(32)}`);
ok('another browser cannot use the grant', st === 401 && !j.sessionToken, `${st} ${JSON.stringify(j)}`);

const b = await signUp({ id: 'g2', email: 'ben@example.com', verified_email: true, name: 'Ben' }, 'ben-1234');
[st, j] = await post('/api/register-settings', { setupToken: b.reg.setupToken, settings: { systemPrompt: 'Be brief' } });
const grantB = j.sessionGrant;
[st, j] = await get(`/api/auth/redeem-grant?token=${grantB}&nonce=${b.nonce}`);
ok('the browser that signed up turns the grant into a session', st === 200 && !!j.sessionToken, `${st} ${JSON.stringify(j)}`);
const tokB = j.sessionToken;
[st, j] = await get('/api/auth/me', tokB);
ok('the session is the new client\'s own, and not an admin\'s', st === 200 && j.role === 'client' && j.clientId === 'ben-1234', `${st} ${JSON.stringify(j)}`);
[st, j] = await get(`/api/auth/redeem-grant?token=${grantB}&nonce=${b.nonce}`);
ok('the grant works once', st === 401, `${st} ${JSON.stringify(j)}`);
[st, j] = await get('/api/installations', tokB);
ok('the session opens the client\'s own data', st === 200 && j.clientId === 'ben-1234' && j.allowedDomains.join() === 'ben-1234.com', `${st} ${JSON.stringify(j)}`);

// ── Skipping the last step ───────────────────────────────────────────────────
const c = await signUp({ id: 'g3', email: 'cara@example.com', verified_email: true, name: 'Cara' }, 'cara-1234');
[st, j] = await post('/api/register-session', { setupToken: c.reg.setupToken });
ok('"Skip to my dashboard" hands back a grant too', st === 200 && /^[0-9a-f-]{36}$/.test(j.sessionGrant || ''), `${st} ${JSON.stringify(j)}`);
const grantC = j.sessionGrant;
[st, j] = await get(`/api/auth/redeem-grant?token=${grantC}&nonce=${c.nonce}`);
const tokC = j.sessionToken;
[st, j] = await get('/api/auth/me', tokC);
ok('and it signs the client in to their own dashboard', st === 200 && j.role === 'client' && j.clientId === 'cara-1234', `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/register-session', { setupToken: c.reg.setupToken });
ok('the setup token cannot start a second session', st === 401 && !j.sessionGrant, `${st} ${JSON.stringify(j)}`);
[st, j] = await post('/api/register-settings', { setupToken: c.reg.setupToken, settings: { systemPrompt: 'Changed later' } });
ok('nor change settings afterwards', st === 401 && JSON.parse(CS.mp.get('client:cara-1234')).systemPrompt !== 'Changed later', `${st}`);

// ── What it will not do ──────────────────────────────────────────────────────
for (const bad of ['', 'nope', 'totp:secret', '11111111-2222-3333-4444-555555555555', null, 7]) {
  [st, j] = await post('/api/register-session', { setupToken: bad });
  if (st !== 401 || j.sessionGrant) { ok(`a made-up setup token starts no session (${JSON.stringify(bad)})`, false, `${st} ${JSON.stringify(j)}`); }
}
ok('a made-up setup token starts no session', true);
// A sign-up whose proof does not say who signed in: the settings are saved, and no session starts
const proofId = crypto.randomUUID();
OT.mp.set(`signup_proof:${proofId}`, JSON.stringify({ email: 'dana@example.com' }));
[st, j] = await post('/api/register', { clientId: 'dana-1234', signupProof: proofId, settings: { companyName: 'Dana', website: 'dana.com' } });
const before = grants();
[st, j] = await post('/api/register-settings', { setupToken: j.setupToken, settings: { systemPrompt: 'Hello' } });
ok('a sign-up that does not say who signed in still saves, with no grant', st === 200 && !j.sessionGrant && grants() === before && JSON.parse(CS.mp.get('client:dana-1234')).systemPrompt === 'Hello', `${st} ${JSON.stringify(j)}`);
// One person's sign-up never opens another client
[st, j] = await get('/api/installations', tokC);
ok('each session sees only its own client', j.clientId === 'cara-1234', JSON.stringify(j));
