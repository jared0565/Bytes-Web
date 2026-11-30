// A website address is refused when nothing answers at it.
//
// The address typed at sign-up was only checked for its shape, so a made-up domain created a client
// and started a trial. The sign-up and the dashboard's website list ask a public DNS service whether
// the address, or its "www." form, has an address record. A lookup that fails, times out or answers
// with something unreadable lets the address through, so an outage elsewhere cannot stop a sign-up.
// It does not prove the visitor owns the domain.
//
// The first version refused only on "no such domain". On the live site a missing sub-domain of a
// real site got through, because a site whose DNS is hosted at Cloudflare answers "exists, no
// records" for every sub-domain that is not there. The answers the DNS service gives below are the
// shapes it really gave on 30 Nov 2026:
//   no-such-domain-83641-zz.com        -> { Status: 3 }                 no such domain
//   bmorris.bytesfx.com (not there)    -> { Status: 0 }, no Answer      exists, no records
//   bytesfx.com, type A                -> { Status: 0, Answer: [A, A] }
//   bytesfx.com, type AAAA             -> { Status: 0 }, no Answer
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

// The DNS service, played here. `dns` says how it answers for a name; a name not listed has no
// records ("exists, no records"), which is what a missing sub-domain of a real site looks like.
//   'site'     an A record, no AAAA (like bytesfx.com)
//   'v6'       an AAAA record only
//   'alias'    a CNAME that leads to an A record
//   'dangling' a CNAME that leads nowhere
//   'nx'       no such domain
//   'down' | 'rubbish' | 'error' | 'servfail'   the service cannot answer
const dns = {};
const asked = [];    // every lookup made: { url, name, type, accept, timed }
let gUser = {};
const answer = (o) => new Response(JSON.stringify(o));
globalThis.fetch = async (u, opt = {}) => {
  u = String(u);
  if (u.startsWith('https://cloudflare-dns.com/dns-query')) {
    const q = new URL(u).searchParams, name = q.get('name'), type = q.get('type');
    asked.push({ url: u, name, type, accept: (opt.headers || {}).Accept, timed: !!opt.signal });
    const how = dns[name];
    if (how === 'down') throw new Error('network down');
    if (how === 'rubbish') return new Response('<html>not json</html>');
    if (how === 'error') return new Response('{"Status":0}', { status: 503 });
    if (how === 'servfail') return answer({ Status: 2 });
    if (how === 'nx') return answer({ Status: 3 });
    if (how === 'site' && type === 'A') return answer({ Status: 0, Answer: [{ name, type: 1, data: '203.0.113.7' }, { name, type: 1, data: '203.0.113.8' }] });
    if (how === 'v6' && type === 'AAAA') return answer({ Status: 0, Answer: [{ name, type: 28, data: '2001:db8::7' }] });
    if (how === 'alias') return answer({ Status: 0, Answer: [{ name, type: 5, data: 'host.example.net.' }, ...(type === 'A' ? [{ name: 'host.example.net', type: 1, data: '203.0.113.9' }] : [])] });
    if (how === 'dangling') return answer({ Status: 0, Answer: [{ name, type: 5, data: 'gone.example.net.' }] });
    return answer({ Status: 0 });
  }
  return u.includes('token') ? new Response(JSON.stringify({ access_token: 'a' })) : new Response(JSON.stringify(gUser));
};
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
let ip = 0;
const call = async (method, path, body, tok) => { const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.4.${Math.floor(ip / 250)}.${++ip % 250}` }; if (tok) h.Authorization = 'Bearer ' + tok;
  const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: h, body: body && JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} }); return r; };
const post = async (path, body, tok) => { const r = await call('POST', path, body, tok); return [r.status, await r.json().catch(() => ({}))]; };
// The proof a sign-in leaves on the server, for the email given
const proofFor = (email) => { const id = crypto.randomUUID(); OT.mp.set(`signup_proof:${id}`, JSON.stringify({ email })); return id; };
let n = 0;
const signUp = (clientId, website, proof) => { const email = `owner${++n}@example.com`; return post('/api/register', { clientId, signupProof: proof || proofFor(email), settings: { companyName: 'Co', website } }); };
const made = (id) => CS.mp.has(`client:${id}`) || !!db.prepare('SELECT 1 FROM crm_settings WHERE client_id = ?').get(id) || [...OT.mp.values()].includes(id);
const sites = (id) => JSON.parse(CS.mp.get(`client:${id}`) || '{}').allowedDomains?.join();
const refused = (st, j) => st === 400 && j.field === 'website' && /could not find that website/i.test(j.error || '');

// ── Sign-up: a domain nobody has ─────────────────────────────────────────────
dns['no-such-bakery.com'] = 'nx'; dns['www.no-such-bakery.com'] = 'nx';
dns['real-bakery.com'] = 'site';
const proof = proofFor('baker@example.com');
let [st, j] = await signUp('bakery-1234', 'https://www.no-such-bakery.com/about', proof);
ok('a sign-up with a made-up domain is refused', refused(st, j), `${st} ${JSON.stringify(j)}`);
ok('and it creates nothing', !made('bakery-1234'));
ok('the lookups were for the domain and its www form alone', asked.length === 4 && asked.every(a => /^https:\/\/cloudflare-dns\.com\/dns-query\?name=(www\.)?no-such-bakery\.com&type=(A|AAAA)$/.test(a.url) && a.accept === 'application/dns-json'), JSON.stringify(asked.map(a => a.url)));
ok('every lookup has a time limit', asked.every(a => a.timed === true));
ok('the refused sign-up keeps its sign-in proof', OT.mp.has(`signup_proof:${proof}`));
asked.length = 0;
[st, j] = await signUp('bakery-1234', 'real-bakery.com', proof);
ok('the corrected address goes through with the same proof', st === 200 && sites('bakery-1234') === 'real-bakery.com', `${st} ${JSON.stringify(j)}`);
ok('a site that answers the first lookup is asked about once', asked.length === 1 && asked[0].name === 'real-bakery.com' && asked[0].type === 'A', JSON.stringify(asked.map(a => a.url)));

// ── Sign-up: the case that got through on the live site ──────────────────────
// A missing sub-domain of a real site whose DNS answers "exists, no records"
[st, j] = await signUp('sub-1234', 'bmorris.real-bakery.com');
ok('a sub-domain that is not there is refused, though its DNS says "exists, no records"', refused(st, j) && !made('sub-1234'), `${st} ${JSON.stringify(j)}`);
[st, j] = await signUp('parked-1234', 'parked-domain.com');
ok('a registered domain with no website is refused', refused(st, j) && !made('parked-1234'), `${st} ${JSON.stringify(j)}`);
dns['gone-alias.com'] = 'dangling';
[st, j] = await signUp('dangling-1234', 'gone-alias.com');
ok('a name that only points at a name with no address is refused', refused(st, j) && !made('dangling-1234'), `${st} ${JSON.stringify(j)}`);

// ── Sign-up: real sites in their different shapes ────────────────────────────
dns['blog.real-bakery.com'] = 'site';
[st, j] = await signUp('blog-1234', 'blog.real-bakery.com');
ok('a sub-domain with an address is accepted', st === 200 && sites('blog-1234') === 'blog.real-bakery.com', `${st} ${JSON.stringify(j)}`);
dns['www.only-www.com'] = 'site';
[st, j] = await signUp('www-1234', 'only-www.com');
ok('a site that answers only at www is accepted', st === 200 && sites('www-1234') === 'only-www.com', `${st} ${JSON.stringify(j)}`);
dns['six.com'] = 'v6';
[st, j] = await signUp('six-1234', 'six.com');
ok('a site with only an IPv6 address is accepted', st === 200, `${st} ${JSON.stringify(j)}`);
dns['shop.hosted.com'] = 'alias';
[st, j] = await signUp('alias-1234', 'shop.hosted.com');
ok('a site that points at a host with an address is accepted', st === 200, `${st} ${JSON.stringify(j)}`);

// ── A lookup that cannot answer never blocks a sign-up ───────────────────────
for (const [how, label] of [['down', 'cannot be reached'], ['rubbish', 'answers with something unreadable'], ['error', 'answers with an error status'], ['servfail', 'reports a server failure']]) {
  dns[`${how}.com`] = how;
  [st, j] = await signUp(`${how}-1234`, `${how}.com`);
  ok(`the sign-up goes through when the DNS service ${label}`, st === 200 && sites(`${how}-1234`) === `${how}.com`, `${st} ${JSON.stringify(j)}`);
}
// The first lookup finds nothing, and one of the others cannot answer: not enough to refuse
dns['www.half.com'] = 'down';
[st, j] = await signUp('half-1234', 'half.com');
ok('one lookup that cannot answer is enough to let the address through', st === 200, `${st} ${JSON.stringify(j)}`);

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

[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', 'bmorris.real-bakery.com'] }, tok);
ok('adding a sub-domain that is not there is refused, and the reply names it', st === 400 && /could not find bmorris\.real-bakery\.com/i.test(j.error || ''), `${st} ${JSON.stringify(j)}`);
ok('and the saved list is unchanged', sites('bakery-1234') === 'real-bakery.com', sites('bakery-1234'));

// An address already on the list is not looked up again: a domain that has since lapsed must not
// stop its owner saving other changes
delete dns['real-bakery.com'];
dns['second-bakery.com'] = 'site';
asked.length = 0;
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', 'second-bakery.com'] }, tok);
ok('a real domain is added beside one already on the list', st === 200 && sites('bakery-1234') === 'real-bakery.com,second-bakery.com', `${st} ${JSON.stringify(j)}`);
ok('only the new address was looked up', asked.map(a => a.name).join() === 'second-bakery.com', asked.map(a => a.name).join());

// A wildcard stands for the domain it sits on
asked.length = 0;
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', '*.no-such-group.com'] }, tok);
ok('a wildcard on a domain with no address is refused', st === 400 && /could not find no-such-group\.com/i.test(j.error || '') && asked.every(a => /^(www\.)?no-such-group\.com$/.test(a.name)), `${st} ${JSON.stringify(j)} ${asked.map(a => a.name).join()}`);
dns['group-bakery.com'] = 'site';
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', '*.group-bakery.com'] }, tok);
ok('a wildcard on a real domain is accepted', st === 200 && sites('bakery-1234') === 'real-bakery.com,*.group-bakery.com', `${st} ${JSON.stringify(j)}`);
dns['down-shop.com'] = 'down';
[st, j] = await post('/api/installations', { allowedDomains: ['real-bakery.com', 'down-shop.com'] }, tok);
ok('the list is saved when the DNS service cannot be reached', st === 200 && sites('bakery-1234') === 'real-bakery.com,down-shop.com', `${st} ${JSON.stringify(j)}`);
