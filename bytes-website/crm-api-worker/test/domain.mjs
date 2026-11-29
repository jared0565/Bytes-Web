// A website address is refused when its domain does not exist.
//
// The address typed at sign-up was only checked for its shape, so a made-up domain created a client
// and started a trial. The sign-up and the dashboard's website list now ask a public DNS service
// whether the domain exists. Only a clear "no such domain" refuses: a lookup that fails, times out
// or answers with something unreadable lets the address through, so an outage elsewhere cannot stop
// a sign-up. It does not prove the visitor owns the domain.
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
const kvs = () => { const mp = new Map(); return { mp, get: async k => mp.get(k) ?? null, put: async (k, v) => { mp.set(k, v); }, delete: async k => mp.delete(k), list: async () => ({ keys: [] }) }; };
const OT = kvs(), CS = kvs();
const env = { DB: { prepare: prep, batch: async s => Promise.all(s.map(x => x.run())) }, JWT_SECRET: 'x', OAUTH_STATE_SECRET: 's', OAUTH_TOKENS: OT, CLIENT_SETTINGS: CS,
  GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', FRONTEND_ONBOARDING_URL: 'https://d/onboarding/', FRONTEND_DASHBOARD_URL: 'https://d/dashboard/' };

// The DNS service, played here. `dns` maps a name to how the service answers for it.
const dns = {};      // name -> 'missing' | 'down' | 'rubbish' | 'error' | 'empty'; anything else exists
const asked = [];    // every lookup made: { url, name, accept, timed }
let gUser = {};
globalThis.fetch = async (u, opt = {}) => {
  u = String(u);
  if (u.startsWith('https://cloudflare-dns.com/dns-query')) {
    const name = new URL(u).searchParams.get('name');
    asked.push({ url: u, name, accept: (opt.headers || {}).Accept, timed: !!opt.signal });
    const how = dns[name];
    if (how === 'down') throw new Error('network down');
    if (how === 'rubbish') return new Response('<html>not json</html>');
    if (how === 'error') return new Response('{"Status":3}', { status: 503 });
    if (how === 'missing') return new Response(JSON.stringify({ Status: 3 }));
    if (how === 'empty') return new Response(JSON.stringify({ Status: 0 })); // registered, no website yet
    return new Response(JSON.stringify({ Status: 0, Answer: [{ name, type: 1, data: '203.0.113.7' }] }));
  }
  return u.includes('token') ? new Response(JSON.stringify({ access_token: 'a' })) : new Response(JSON.stringify(gUser));
};
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0;
const call = async (method, path, body, tok) => { const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.4.0.${++ip}` }; if (tok) h.Authorization = 'Bearer ' + tok;
  const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} }); return r; };
const post = async (path, body, tok) => { const r = await call('POST', path, body, tok); return [r.status, await r.json().catch(() => ({}))]; };
// The proof a sign-in leaves on the server, for the email given
const proofFor = (email) => { const id = crypto.randomUUID(); OT.mp.set(`signup_proof:${id}`, JSON.stringify({ email })); return id; };
const signUp = (clientId, email, website, proof = proofFor(email)) => post('/api/register', { clientId, signupProof: proof, settings: { companyName: 'Co', website } });
const made = (id) => CS.mp.has(`client:${id}`) || !!db.prepare('SELECT 1 FROM crm_settings WHERE client_id = ?').get(id) || [...OT.mp.values()].includes(id);
const sites = (id) => JSON.parse(CS.mp.get(`client:${id}`) || '{}').allowedDomains?.join();

// ── Sign-up ──────────────────────────────────────────────────────────────────
dns['no-such-bakery.com'] = 'missing';
const proof = proofFor('baker@example.com');
let [st, j] = await signUp('bakery-1234', 'baker@example.com', 'https://www.no-such-bakery.com/about', proof);
ok('a sign-up with a made-up domain is refused', st === 400 && j.field === 'website' && /could not find that website/i.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
ok('and it creates nothing', !made('bakery-1234'));
ok('the lookup was for the domain alone', asked.length === 1 && asked[0].url === 'https://cloudflare-dns.com/dns-query?name=no-such-bakery.com&type=A' && asked[0].accept === 'application/dns-json', JSON.stringify(asked));
ok('the lookup has a time limit', asked[0].timed === true);
ok('the refused sign-up keeps its sign-in proof', OT.mp.has(`signup_proof:${proof}`));
[st, j] = await signUp('bakery-1234', 'baker@example.com', 'real-bakery.com', proof);
ok('the corrected address goes through with the same proof', st === 200 && sites('bakery-1234') === 'real-bakery.com', `${st} ${JSON.stringify(j)}`);

dns['parked.com'] = 'empty';
[st, j] = await signUp('parked-1234', 'parked@example.com', 'parked.com');
ok('a registered domain with no website yet is accepted', st === 200, `${st} ${JSON.stringify(j)}`);

// ── A lookup that cannot answer never blocks a sign-up ───────────────────────
for (const [how, label] of [['down', 'the DNS service cannot be reached'], ['rubbish', 'the DNS service answers with something unreadable'], ['error', 'the DNS service answers with an error status']]) {
  dns[`${how}.com`] = how;
  [st, j] = await signUp(`${how}-1234`, `${how}@example.com`, `${how}.com`);
  ok(`the sign-up goes through when ${label}`, st === 200 && sites(`${how}-1234`) === `${how}.com`, `${st} ${JSON.stringify(j)}`);
}

// ── Sub-domains ──────────────────────────────────────────────────────────────
dns['shop.real-bakery.com'] = 'missing';
[st, j] = await signUp('shop-1234', 'shop@example.com', 'shop.real-bakery.com');
ok('a sub-domain that does not exist is refused, though its parent does', st === 400 && j.field === 'website' && !made('shop-1234'), `${st} ${JSON.stringify(j)}`);
[st, j] = await signUp('blog-1234', 'blog@example.com', 'blog.real-bakery.com');
ok('a sub-domain that exists is accepted', st === 200 && sites('blog-1234') === 'blog.real-bakery.com', `${st} ${JSON.stringify(j)}`);

// ── The dashboard's website list ─────────────────────────────────────────────
// The baker signs in to the dashboard
gUser = { id: 'g1', email: 'baker@example.com', name: 'Baker', verified_email: true };
const nonce = 'abcdefabcdefabcdef123456';
const state = await mod.generateOAuthState('s', 'dashboard', '', nonce);
const back = await call('GET', `/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);
const grant = new URL(back.headers.get('location')).searchParams.get('session_grant');
const tok = (await (await call('GET', `/api/auth/redeem-grant?token=${grant}&nonce=${nonce}`)).json()).sessionToken;
ok('(the baker is signed in)', !!tok);
// A plan with room for more than one website
db.prepare("UPDATE crm_settings SET plan = 'pro', trial_ends_at = 0 WHERE client_id = 'bakery-1234'").run();
const room = (await (await call('GET', '/api/installations', null, tok)).json()).maxDomains;
ok('(the plan has room for a second website)', room === -1 || room >= 2, String(room));

dns['no-such-shop.com'] = 'missing';
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', 'no-such-shop.com'] }, tok);
ok('adding a made-up domain is refused, and the reply names it', st === 400 && /could not find no-such-shop\.com/i.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
ok('and the saved list is unchanged', sites('bakery-1234') === 'real-bakery.com', sites('bakery-1234'));

// An address already on the list is not looked up again: a domain that has since lapsed must not
// stop its owner saving other changes
dns['real-bakery.com'] = 'missing';
asked.length = 0;
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', 'second-bakery.com'] }, tok);
ok('a real domain is added beside one already on the list', st === 200 && sites('bakery-1234') === 'real-bakery.com,second-bakery.com', `${st} ${JSON.stringify(j)}`);
ok('only the new address was looked up', asked.map(a => a.name).join() === 'second-bakery.com', asked.map(a => a.name).join());

// A wildcard stands for the domain it sits on
dns['no-such-group.com'] = 'missing';
asked.length = 0;
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', '*.no-such-group.com'] }, tok);
ok('a wildcard on a made-up domain is refused', st === 400 && asked.map(a => a.name).join() === 'no-such-group.com', `${st} ${JSON.stringify(j)} ${asked.map(a => a.name).join()}`);
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', '*.group-bakery.com'] }, tok);
ok('a wildcard on a real domain is accepted', st === 200 && sites('bakery-1234') === 'real-bakery.com,*.group-bakery.com', `${st} ${JSON.stringify(j)}`);
dns['down-shop.com'] = 'down';
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', 'down-shop.com'] }, tok);
ok('the list is saved when the DNS service cannot be reached', st === 200 && sites('bakery-1234') === 'real-bakery.com,down-shop.com', `${st} ${JSON.stringify(j)}`);
