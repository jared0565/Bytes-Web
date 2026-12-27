// The chat worker and crm-api running together on one database made from the real migrations. leaddel and locked use it.
// run.mjs puts this file next to the suites in .build.
import { DatabaseSync } from 'node:sqlite'; import { readFileSync, readdirSync } from 'node:fs'; import { createHmac, createHash } from 'node:crypto';
export const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, c ? '' : typeof x === 'string' ? x : JSON.stringify(x));
console.error = () => {}; console.warn = () => {}; // faults are caused on purpose
const print = console.log; console.log = (...a) => { if (typeof a[0] === 'string' && /^(PASS|FAIL)/.test(a[0])) print(...a); };
const realNow = Date.now; let ahead = 0; Date.now = () => realNow() + ahead;
export const setClock = (iso) => { ahead = Date.parse(iso) - realNow(); }, pass = (ms) => { ahead += ms; };
const MIG = new URL('../../migrations/', import.meta.url);
export const HOUR = 3600e3;
const migrations = readdirSync(MIG).sort().flatMap(f => readFileSync(new URL(f, MIG), 'utf8').replace(/^\s*--.*$/gm, '').split(/;\s*(?:\r?\n|$)/)).filter(s => s.trim());
let n = 0;
export async function world(mode = 'ai', { secret = 'shared' } = {}) {
  setClock('2026-12-25T10:00:00Z');
  const chat = await import(`./chat-bundle.mjs?${++n}`), crm = await import(`./src/index.js?${n}`);
  const db = new DatabaseSync(':memory:');
  for (const s of migrations) try { db.exec(s); } catch (e) { if (!/duplicate|already exists/.test(e.message)) throw e; }
  db.exec("INSERT INTO crm_settings (client_id, default_campaign_mode, auto_approve_campaigns, plan) VALUES ('acme','ai',1,'pro'),('other','ai',1,'pro')");
  const w = { db, crm, sent: [], hooks: {}, faults: [], before: [] };
  const run = async (who, sql, args) => {
    const b = w.before.findIndex(h => h.re.test(sql)); if (b >= 0) await w.before.splice(b, 1)[0].fn();
    for (const f of w.faults) if (f.re.test(sql) && (!f.who || f.who === who) && f.times-- > 0) throw new Error('D1_ERROR: ' + (f.say || 'Network connection lost.'));
    return exec(sql, args);
  };
  const exec = (sql, args) => { if (/\bRETURNING\b|^\s*SELECT/i.test(sql)) return { results: db.prepare(sql).all(...args), meta: { changes: 0 } }; const r = db.prepare(sql).run(...args); return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; };
  const DB = (who) => ({
    prepare: (sql) => { let a = []; const o = { sql, args: () => a, bind: (...x) => { a = x; return o; }, all: () => run(who, sql, a), run: () => run(who, sql, a), first: async () => (await run(who, sql, a)).results[0] ?? null }; return o; },
    // All or nothing, as D1's batch is
    batch: async (l) => { for (const s of l) { const f = w.faults.find(f => f.re.test(s.sql) && f.times-- > 0); if (f) throw new Error('D1_ERROR: ' + (f.say || 'down')); } db.exec('BEGIN'); try { const r = l.map(s => exec(s.sql, s.args())); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
  });
  const kv = (init) => { const m = new Map(init); return { get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async k => { m.delete(k); }, list: async ({ prefix }) => ({ keys: [...m.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) }; };
  const cfg = JSON.stringify({ companyName: 'Acme Dental', mode, allowedDomains: ['acme.com'], services: ['Check-ups', 'Implants'], alertEmail: 'owner@acme.com' });
  const S = kv([['client:acme', cfg], ['client:other', cfg]]), mail = JSON.stringify({ provider: 'resend', fromEmail: 'hi@acme.com', fromName: 'Acme', apiKey: 're_x' });
  const waits = []; w.ctx = { waitUntil: p => waits.push(p) }; w.settle = async () => { while (waits.length) await waits.shift(); };
  const shared = secret ? { WEBHOOK_SECRET: secret } : {};
  w.env = { ...shared, DB: DB('crm'), JWT_SECRET: 'x', REPLY_DOMAIN: 'reply.bytesfx.com', ADMIN_EMAILS: 'boss@bytesfx.com', CLIENT_SETTINGS: S, OAUTH_TOKENS: kv([['mail:acme', mail], ['mail:other', mail], ['mail:default', mail]]), FILES: { put: async () => {}, delete: async () => {} },
    LLM: { complete: async (a) => { await w.hooks.llm?.(a); return { text: /extract facts/.test(a.system) ? '{"need":"Site"}' : /closing sequence/.test(a.prompt) ? '{"next_best_action":"x","emails":[{"subject":"a","body":"Hi there"}]}' : 'x' }; } } };
  const cenv = { ...shared, DB: DB('chat'), GEMINI_API_KEY: 'k', ADMIN_API_KEY: 'k', CLIENT_SETTINGS: S };
  globalThis.fetch = async (u, o = {}) => { u = String(u);
    if (u.includes('dns-query')) return new Response('{"Answer":[{"data":"10 route1.mx.cloudflare.net."}]}');
    if (u.includes('api.resend.com')) { const b = JSON.parse(o.body); w.sent.push({ from: b.from, to: [].concat(b.to)[0], subject: b.subject, html: b.html, replyTo: b.reply_to }); if (w.mailDown) return new Response('{}', { status: 500 }); await w.hooks.sent?.(b); return new Response('{"id":"x"}'); }
    if (u.includes('crm-api.')) return crm.default.fetch(new Request(u, o), w.env, w.ctx);
    if (u.includes('generateContent')) { const extract = /extract facts about the website VISITOR/.test(String(o.body)); await w.hooks[extract ? 'extract' : 'ai']?.();
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: extract ? '{"name":"","need":"Implants","summary":"Wants implants"}'   : `[${w.label || 'business'}]\nSure, we can help with that.` }] } }] })); }
    return new Response('{}', { status: 404 }); };
  // The chat worker's first waitUntil is the request itself. It is awaited here, so settle() leaves it out: a message sent
  // while another is being answered would wait for that one, and that one for it
  w.say = async (c, message, { ip = '1.2.3.4', client = 'acme' } = {}) => { pass(20); let own = true; const ctx = { waitUntil: p => { if (own) own = false; else w.ctx.waitUntil(p); } }; const r = await (await chat.default.fetch(new Request('https://ai.bytesfx.com/', { method: 'POST', headers: { Origin: 'https://acme.com', 'CF-Connecting-IP': ip }, body: JSON.stringify({ message, clientId: client, sessionId: c.id }) }), cenv, ctx)).json(); if (r.sessionId) c.id = r.sessionId; if (!c.hold) await w.settle(); return r; };
  w.api = async (method, path, body, who = { role: 'client', clientId: 'acme' }) => { pass(20); const t = await crm.signJWT(who, 'x'); const r = await crm.default.fetch(new Request('http://x' + path, { method, headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), w.env, w.ctx); return { status: r.status, body: await r.json().catch(() => null) }; };
  w.q = (s, ...a) => db.prepare(s).all(...a).map(r => ({ ...r })); w.one = (s, ...a) => w.q(s, ...a)[0];
  w.leads = () => w.q('SELECT email FROM leads').map(r => r.email).join(); w.text = () => w.q("SELECT user_message AS u FROM chat_logs WHERE COALESCE(user_message, '') != ''").map(r => r.u);
  w.today = () => w.one("SELECT COUNT(*) AS n FROM chat_logs WHERE client_id = 'acme'").n;
  w.chatDel = (id, client = 'acme') => w.api('DELETE', `/api/chats/${encodeURIComponent(id)}?messages=${id.startsWith('row:') ? 1 : w.q('SELECT 1 FROM chat_logs WHERE session_id = ? AND client_id = ?', id, client).length}`); w.del = (q = '?chat=1', email = null) => w.api('DELETE', `/api/leads/${w.one(`SELECT id FROM leads${email ? ` WHERE email = '${email}'` : ''}`).id}${q}`);
  w.mails = (to) => w.sent.filter(m => m.to === to).length;
  w.lead = (id, more = {}) => { const l = { id, client_id: 'acme', name: 'Ann Lee', email: `ann${id}@clinic.org`, service: 'Implants', timestamp: Date.now() - HOUR, is_verified: 1, pipeline_stage: 'lead', ...more }, k = Object.keys(l); db.prepare(`INSERT INTO leads (${k}) VALUES (${k.map(() => '?')})`).run(...Object.values(l)); };
  await w.api('GET', '/api/leads'); await w.api('POST', '/api/people/find', { email: 'nobody@nowhere.org' }); // the tables and columns the workers add themselves
  return w;
}
