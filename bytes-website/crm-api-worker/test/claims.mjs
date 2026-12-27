// One gate for a sign-up.
//
// A sign-up used to pass a row of separate checks in KV before anything was written: two requests
// racing with one proof both passed and made two accounts, a client ID freed by a deletion could be
// registered again by anyone who read it from the old install snippet, and a sign-up that failed
// halfway left a client with no owner. Now the mailbox and the client ID are each claimed by one
// conditional insert in the database before anything else is written:
//   - the second of two racing sign-ups is refused;
//   - a client ID is held for good, deleted or not (scrambled from 24 months after the deletion: limits.mjs);
//   - a claim not finished within 10 minutes (a crash) can be taken over, so nobody is locked out;
//   - a sign-up that fails undoes only what it made.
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
  FILES: { delete: async () => {} }, GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs',
  FRONTEND_ONBOARDING_URL: 'https://web.test/onboarding/', FRONTEND_DASHBOARD_URL: 'https://web.test/dashboard/' };
OT.mp.set('mail:default', JSON.stringify({ provider: 'resend', apiKey: 'test-key', fromEmail: 'contact@bytesfx.test', fromName: 'BytesFX' }));

// The mail service and the public DNS service, played here. A name that starts "nosuch-" does not exist.
const sent = [];
globalThis.fetch = async (u, opt = {}) => {
  u = String(u);
  if (u.includes('dns-query')) return new Response(JSON.stringify(new URL(u).searchParams.get('name').replace(/^www\./, '').startsWith('nosuch-') ? { Status: 3 } : { Status: 0, Answer: [{ type: 1 }] }));
  if (u.startsWith('https://api.resend.com/')) { const b = JSON.parse(opt.body); sent.push({ to: b.to[0], subject: b.subject, html: b.html }); return new Response('{}'); }
  throw new Error('no network in this suite: ' + u.slice(0, 60));
};
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0;
const call = async (method, path, body, tok, addr) => { const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': addr || `10.7.${Math.floor(++ip / 250)}.${ip % 250}` }; if (tok) h.Authorization = 'Bearer ' + tok;
  const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} });
  return [r.status, await r.clone().json().catch(() => ({})), r]; };
const post = (path, body, tok) => call('POST', path, body, tok);
const get = (path, tok) => call('GET', path, null, tok);
const nonce = (c) => c.repeat(32);
const tokenIn = (m) => { try { return new URL(m.html.match(/href="([^"]+)"/)[1]).searchParams.get('email_token') || ''; } catch { return ''; } };
const anHourLater = () => [...OT.mp.keys()].filter(k => k.startsWith('rl:')).forEach(k => OT.mp.delete(k));
// Asks for a sign-up link. Returns the status, the reply and how many emails went out.
const ask = async (email) => { anHourLater(); const n = sent.length; const [st, j] = await post('/api/signup/email-link', { email }); return { st, j, mails: sent.length - n }; };
// A used mailbox gets the reply any address gets, and the notice by email in place of a link
const toldUsed = async (email) => { const r = await ask(email); return r.st === 200 && r.mails === 1 && /already been used/i.test(sent.at(-1).html) && !tokenIn(sent.at(-1)); };
const admin = await mod.signJWT({ role: 'admin' }, 'x');
await get('/api/leads', admin); // creates the sales tables a client deletion clears

// ── The claims table ─────────────────────────────────────────────────────────
const { claimKeys, claimSignup, finishSignup, dropPendingClaims } = mod.__internals;
const rows = (id) => db.prepare('SELECT COUNT(*) n FROM signup_claims WHERE client_id = ?').get(id).n;
const claim = async (email, id, at) => claimSignup(env, await claimKeys(env, email, id), id, at);
ok('first claim wins', (await claim('a.b+x@gmail.com', 'one-1', 1e6)).ok === true);
ok('other spelling of the mailbox is refused', (await claim('ab@googlemail.com', 'two-2', 1e6 + 1)).taken === 'email');
ok('a refused claim leaves nothing behind', rows('two-2') === 0);
ok('same client ID is refused', (await claim('f@x.com', 'one-1', 1e6 + 5)).taken === 'client');
ok('the address is not stored', db.prepare("SELECT COUNT(*) n FROM signup_claims WHERE value LIKE '%@%'").get().n === 0);
ok('stale pending claim is taken over', (await claim('a.b@gmail.com', 'six-6', 1e6 + 600001)).ok === true);
await finishSignup(env, 'six-6');
ok('a finished claim is never taken over', (await claim('ab@gmail.com', 'seven-7', 9e12)).taken === 'email');
await claim('d@x.com', 'four-4', 1e6 + 6); await dropPendingClaims(env, 'four-4');
ok('dropping frees a pending claim', (await claim('d@x.com', 'eight-8', 1e6 + 7)).ok === true);
await dropPendingClaims(env, 'six-6');
ok('dropping never frees a finished claim', rows('six-6') === 2);

// ── /api/register goes through the gate ──────────────────────────────────────
const proofFor = async (email) => { await ask(email); const [, c] = await post('/api/signup/email-confirm', { token: tokenIn(sent.at(-1)), nonce: nonce('n') }); return c.signupProof; };
const reg = (id, site, proof) => post('/api/register', { clientId: id, signupProof: proof, settings: { companyName: id, website: site } });
const signUp = async (email, id) => reg(id, `${id}.com`, await proofFor(email));
const has = (id) => db.prepare('SELECT COUNT(*) n FROM crm_settings WHERE client_id = ?').get(id).n === 1;

const p = await proofFor('race@x.com');
const both = await Promise.all([reg('race-aaaa', 'race-a.com', p), reg('race-bbbb', 'race-b.com', p)]);
ok('one proof makes one account', both.filter(([st]) => st === 200).length === 1 && both.filter(([st]) => st === 409).length === 1, both.map(([st]) => st).join());
ok('the loser left no client behind', has('race-aaaa') !== has('race-bbbb') && CS.mp.has('client:race-aaaa') !== CS.mp.has('client:race-bbbb'));
// Two spellings of one Gmail inbox, each with its own confirmed link, signing up at the same moment
const [pa, pb] = [await proofFor('al.ias+1@gmail.com'), await proofFor('alias@googlemail.com')];
const twins = await Promise.all([reg('twin-aaaa', 'twin-a.com', pa), reg('twin-bbbb', 'twin-b.com', pb)]);
ok('one mailbox makes one account, however it is spelled', twins.filter(([st]) => st === 200).length === 1 && twins.filter(([st, j]) => st === 409 && j.used === true).length === 1, twins.map(([st]) => st).join());
ok('the refused spelling left no client behind', has('twin-aaaa') !== has('twin-bbbb') && CS.mp.has('client:twin-aaaa') !== CS.mp.has('client:twin-bbbb'));

ok('a sign-up finishes its claims', (await signUp('first@x.com', 'gone-aaaa'))[0] === 200 && db.prepare("SELECT COUNT(*) n FROM signup_claims WHERE client_id = 'gone-aaaa' AND done = 1").get().n === 2);
await call('DELETE', '/api/admin/clients/gone-aaaa', { confirm: 'gone-aaaa' }, admin);
ok('a deleted client ID cannot be registered again', (await reg('gone-aaaa', 'brand-new.com', await proofFor('third@x.com')))[0] === 409);

OT.mp.set('email_used:old@x.com', JSON.stringify({ email: 'old@x.com', clientId: 'gone', at: 1 }));
db.exec("INSERT INTO crm_settings (client_id) VALUES ('legacy-1111')");
ok('account from before the table is still refused', await toldUsed('old@x.com') && (await reg('legacy-1111', 'legacy.com', await proofFor('fourth@x.com')))[0] === 409);
ok('a sign-up that fails on a taken ID leaves the existing client whole', has('legacy-1111') && rows('legacy-1111') === 0);

const realPut = CS.put; CS.put = async () => { throw new Error('KV down'); };
const [st5] = await reg('crash-aaaa', 'crash.com', await proofFor('crash@x.com')); CS.put = realPut;
ok('a failed sign-up leaves no client, no claim and no link', st5 === 500 && !has('crash-aaaa') && rows('crash-aaaa') === 0 && !OT.mp.has('email_client:crash@x.com') && !OT.mp.has('email_used:crash@x.com'), String(st5));
ok('the same mailbox can sign up straight after the failure', (await reg('crash-bbbb', 'crash.com', await proofFor('crash@x.com')))[0] === 200);

// ── The hourly limit counts sign-ups, not mistyped websites ──────────────────
// Every proof is fetched first: asking for a link clears the suite's rate-limit counters (anHourLater)
const regFrom = (addr, id, site, proof) => call('POST', '/api/register', { clientId: id, signupProof: proof, settings: { companyName: id, website: site } }, null, addr);
const lp = await proofFor('limit@x.com');
const more = []; for (let i = 0; i < 5; i++) more.push(await proofFor(`limit${i}@x.com`));
const badSix = []; for (let i = 0; i < 6; i++) badSix.push(await regFrom('10.9.9.9', 'lim-aaaa', `nosuch-${i}.com`, lp));
const good = await regFrom('10.9.9.9', 'lim-aaaa', 'limit-site.com', lp);
ok('six bad websites do not use up the sign-up limit', badSix.every(([st, j]) => st === 400 && j.field === 'website') && good[0] === 200, badSix.map(([st]) => st).join() + ' ' + good[0]);
const four = []; for (let i = 0; i < 4; i++) four.push((await regFrom('10.9.9.9', `lim-b${i}bb`, `limit-${i}.com`, more[i]))[0]);
ok('the sixth real sign-up from one network in an hour is refused', four.join() === '200,200,200,200' && (await regFrom('10.9.9.9', 'lim-cccc', 'limit-9.com', more[4]))[0] === 429, four.join());

// ── A setup token ends with its client; a release frees the mailbox only ─────
const fresh = await reg('tok-aaaa', 'tok.com', await proofFor('tok@x.com'));
ok('a fresh sign-up still gets its session', (await post('/api/register-session', { setupToken: fresh[1].setupToken }))[1].sessionGrant?.length === 36);
const doomed = await reg('tok-bbbb', 'tok2.com', await proofFor('tok2@x.com'));
await call('DELETE', '/api/admin/clients/tok-bbbb', { confirm: 'tok-bbbb' }, admin);
const late = await post('/api/register-session', { setupToken: doomed[1].setupToken });
ok('a setup token for a deleted client gives no session', late[0] === 401 && !late[1].sessionGrant, `${late[0]} ${JSON.stringify(late[1])}`);
ok('and it is used up all the same', !OT.mp.has(`setup:${doomed[1].setupToken}`));
ok('the mailbox stays used after the delete', await toldUsed('tok2@x.com'));
await post('/api/admin/used-emails/release', { email: 'tok2@x.com' }, admin);
ok('a released mailbox can register again', (await reg('tok-cccc', 'tok2.com', await proofFor('tok2@x.com')))[0] === 200);
ok('releasing never frees the client ID', (await reg('tok-bbbb', 'tok3.com', await proofFor('tok3@x.com')))[0] === 409);

// ── A deleted client gets no session, and keeps none ─────────────────────────
// Every client sign-in ends in a two-minute grant (sign-up, the emailed link, an owner's provider sign-in).
// A client deleted inside those two minutes must not get a session from it. And the delete ends an owner's
// session by listing KV, which can lag: a session it misses must stop working all the same.
const redeem = (g) => get(`/api/auth/redeem-grant?token=${g}&nonce=${nonce('n')}`);
const userIdOf = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email)?.id;
const grantFor = async (id, email) => { const [, j] = await reg(id, `${id}.com`, await proofFor(email)); return (await post('/api/register-session', { setupToken: j.setupToken }))[1].sessionGrant; };
const gone = await grantFor('ses-aaaa', 'ses1@x.com');
await call('DELETE', '/api/admin/clients/ses-aaaa', { confirm: 'ses-aaaa' }, admin);
const [stGone, jGone] = await redeem(gone);
ok('a grant for a client deleted since gives no session', stGone === 401 && !jGone.sessionToken, `${stGone} ${JSON.stringify(jGone)}`);
ok('and starts none', !OT.mp.has(`active_session:${userIdOf('ses1@x.com')}`));
const [stLive, jLive] = await redeem(await grantFor('ses-bbbb', 'ses2@x.com'));
ok('a live client\'s grant still gives a session', stLive === 200 && !!jLive.sessionToken, String(stLive));
OT.mp.set('session_grant:00000000-0000-4000-8000-000000000001', JSON.stringify({ role: 'admin', clientId: 'agency_demo', provider: 'google', userId: 9001, email: 'boss@bytesfx.com', nonce: nonce('n'), maxAge: 3600 }));
const [stAdm, jAdm] = await redeem('00000000-0000-4000-8000-000000000001');
ok('an admin grant is not affected', stAdm === 200 && !!jAdm.sessionToken, String(stAdm));
ok('a live client\'s session works', (await get('/api/leads', jLive.sessionToken))[0] === 200);
// The delete's KV list misses the owner (a list that lags), so its session is not ended there. The delete also
// checks users created in the last day key by key (clientOwnerIds), so this owner is made older than that.
db.prepare('UPDATE users SET created_at = 0 WHERE lower(email) = ?').run('ses2@x.com');
const realList = OT.list; OT.list = async (o = {}) => (o.prefix === 'email_client:' ? { keys: [], list_complete: true } : realList(o));
await call('DELETE', '/api/admin/clients/ses-bbbb', { confirm: 'ses-bbbb' }, admin); OT.list = realList;
ok('(the delete missed this session)', OT.mp.has(`active_session:${userIdOf('ses2@x.com')}`));
const [stMissed] = await get('/api/leads', jLive.sessionToken);
ok('a session the delete missed stops working', stMissed === 401, String(stMissed));
ok('it cannot save settings for the deleted client', (await post('/api/installations', { allowedDomains: ['ses-bbbb.com'] }, jLive.sessionToken))[0] === 401 && !CS.mp.has('client:ses-bbbb'));
ok('an admin session still works', (await get('/api/leads', jAdm.sessionToken))[0] === 200);
// A database fault while asking is not "session expired": that reply would sign a live owner out
const [, jUp] = await redeem(await grantFor('ses-cccc', 'ses3@x.com'));
const realPrepare = env.DB.prepare; env.DB.prepare = (sql) => { if (/FROM crm_settings WHERE client_id/.test(sql)) throw new Error('D1 down'); return realPrepare(sql); };
const [stDown] = await get('/api/leads', jUp.sessionToken); env.DB.prepare = realPrepare;
ok('a database fault in the check is a 500, not a sign-out', stDown === 500, String(stDown));
ok('and the session works again once the database is back', (await get('/api/leads', jUp.sessionToken))[0] === 200);

// ── A website that has had a trial before is flagged for the admin, not refused ──
const clientsNow = async () => (await get('/api/admin/clients', admin))[1].clients;
const earlier = (list, id) => list.find(c => c.clientId === id)?.earlierWebsites;
await reg('web-aaaa', 'https://www.Repeat.co.uk/about', await proofFor('w1@x.com'));
const second = await reg('web-bbbb', 'blog.repeat.co.uk', await proofFor('w2@x.com'));
ok('a repeat website still signs up', second[0] === 200, String(second[0]));
let list = await clientsNow();
ok('the second account is flagged with the first', earlier(list, 'web-bbbb')?.length === 1 && earlier(list, 'web-bbbb')[0].clientId === 'web-aaaa' && earlier(list, 'web-bbbb')[0].domain === 'repeat.co.uk', JSON.stringify(earlier(list, 'web-bbbb')));
ok('the first account is not flagged', earlier(list, 'web-aaaa')?.length === 0);
await reg('web-cccc', 'a.github.io', await proofFor('w3@x.com')); await reg('web-dddd', 'b.github.io', await proofFor('w4@x.com'));
await reg('web-eeee', 'facebook.com', await proofFor('w5@x.com')); await reg('web-ffff', 'facebook.com', await proofFor('w6@x.com'));
list = await clientsNow();
ok('two sites on a shared ending or a shared host are not a repeat', ['web-dddd', 'web-ffff'].every(id => earlier(list, id)?.length === 0), JSON.stringify(['web-dddd', 'web-ffff'].map(id => earlier(list, id))));
const owner = await mod.signJWT({ role: 'client', clientId: 'web-cccc' }, 'x');
const swap = await post('/api/installations', { allowedDomains: ['repeat.co.uk'] }, owner);
ok('a website swapped in on the dashboard is flagged too', swap[0] === 200 && earlier(await clientsNow(), 'web-cccc')?.some(w => w.domain === 'repeat.co.uk'), String(swap[0]));
await call('DELETE', '/api/admin/clients/web-aaaa', { confirm: 'web-aaaa' }, admin);
ok('the flag outlives the deleted first account', earlier(await clientsNow(), 'web-bbbb')?.length === 1);
