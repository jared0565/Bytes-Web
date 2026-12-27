// Deleting a client when something goes wrong: a fault at any step is reported, a second try finishes it, a client
// who is still there keeps a working account, and nothing is saved or sent for one who is gone.
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, c ? '' : x);
console.error = () => {}; console.warn = () => {}; console.log = ((log) => (...a) => { if (/^(PASS|FAIL)$/.test(a[0])) log(...a); })(console.log);

const db = new DatabaseSync(':memory:'), now = Date.now(), HOUR = 3600e3;
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT, trial_started_at INTEGER, trial_ends_at INTEGER);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, service TEXT, budget TEXT, summary TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, next_best_action TEXT, timestamp INTEGER, updated_at INTEGER, session_id TEXT);
CREATE TABLE email_sequences (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id TEXT, email_number INTEGER, subject TEXT, body TEXT, status TEXT, scheduled_for INTEGER);
CREATE TABLE chat_logs (id INTEGER PRIMARY KEY, client_id TEXT, user_message TEXT, bot_response TEXT, timestamp INTEGER, session_id TEXT, flag TEXT, visitor TEXT);
CREATE TABLE automations (id INTEGER PRIMARY KEY, client_id TEXT);
CREATE TABLE email_templates (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, steps_json TEXT);
CREATE TABLE page_views (id INTEGER PRIMARY KEY, site TEXT, ts INTEGER);
CREATE TABLE ai_usage (day TEXT, client_id TEXT, kind TEXT, model TEXT, calls INTEGER, tokens_in INTEGER, tokens_out INTEGER, cost REAL, unpriced INTEGER, PRIMARY KEY (day, client_id, kind, model));
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, social_id TEXT UNIQUE, provider TEXT, email TEXT UNIQUE, name TEXT, picture TEXT, created_at INTEGER);`); // no "roles": a table this database never had
let failSql = null, failKv = null, onSql = null;
const prep = (sql) => {
    let a = [];
    const go = (how) => async () => { await onSql?.(sql, a); if (failSql?.(sql, a)) throw new Error('D1_ERROR: storage fault'); return how(); };
    const run = () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; };
    const o = { sql, bind: (...x) => { a = x; return o; }, all: go(() => ({ results: db.prepare(sql).all(...a) })), first: go(() => db.prepare(sql).get(...a) ?? null), run: go(run) };
    return o;
};
const kv = new Map(), kvDo = (what, k) => { if (failKv?.(what, k)) throw new Error('KV fault'); };
const KV = { get: async k => { kvDo('get', k); return kv.get(k) ?? null; }, put: async (k, v) => { kvDo('put', k); kv.set(k, v); }, delete: async k => { kvDo('delete', k); kv.delete(k); },
    list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
let failFiles = false;
const files = new Set(), mails = [];
globalThis.fetch = async (u, init) => { if (!String(u).includes('api.resend.com')) throw new Error('no network'); mails.push(JSON.parse(init.body)); return new Response('{"id":"m"}'); };
const env = { DB: { prepare: prep, batch: async s => { const out = []; for (const x of s) out.push(await x.run()); return out; } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV,
    FILES: { delete: async ks => { if (failFiles) throw new Error('R2 fault'); [].concat(ks).forEach(k => files.delete(k)); } } };
let waiting = [];
const ctx = { waitUntil: p => waiting.push(Promise.resolve(p).catch(() => {})) }, settle = async () => { while (waiting.length) await Promise.all(waiting.splice(0)); };
const admin = await mod.signJWT({ role: 'admin' }, 'x');
const call = async (method, path, body) => {
    const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), env, ctx);
    return [r.status, await r.json().catch(() => ({}))];
};
const erase = (id) => call('DELETE', `/api/admin/clients/${id}`, { confirm: id });
const count = (table, id, column = 'client_id') => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${column} = ?`).get(id).n;
const newLead = (id, more = {}) => Number(db.prepare('INSERT INTO leads (client_id, name, email, timestamp, session_id) VALUES (?, ?, ?, ?, ?)').run(id, 'Vi', more.email || `v@${id}-visitor.com`, more.at || Date.now(), `sess-${id}`).lastInsertRowid);
const webhook = async (leadId) => { const r = await call('POST', '/api/webhooks/new-lead', { leadId }); await settle(); return r[0]; };
const hourly = async () => { const at = new Date(); at.setUTCHours(5, 7, 0, 0); await mod.default.scheduled({ scheduledTime: at.getTime() }, env, ctx); await settle(); };
const listed = async (id) => (await call('GET', '/api/admin/clients'))[1].clients?.find(c => c.clientId === id);
const record = (id) => count('settings_history', id) && db.prepare(`SELECT COUNT(*) n FROM settings_history WHERE client_id = ? AND field = 'client' AND new_value = '"deleted"'`).get(id).n;
await call('GET', '/api/leads'); await mod.__internals.ensureAccountSchema(env); await listed('x'); await hourly(); // makes the tables
db.exec('CREATE TABLE IF NOT EXISTS chat_alerts (client_id TEXT, session_id TEXT, lead_id INTEGER, at INTEGER, sent INTEGER, confirmed INTEGER)');

const SENDER = JSON.stringify({ provider: 'resend', fromEmail: 'hi@sender.com', apiKey: ['re', 'made', 'up'].join('_') });
const user = (id) => db.prepare('SELECT * FROM users WHERE email = ?').get(`o@${id}.com`);
const twoStep = (id) => db.prepare('SELECT enabled FROM user_2fa WHERE user_id = ?').get(user(id).id)?.enabled;
const client = (id) => {
    db.prepare("INSERT INTO crm_settings VALUES (?, 'ai', 0, 'starter', 0, 0)".replace('VALUES', '(client_id, default_campaign_mode, auto_approve_campaigns, plan, trial_started_at, trial_ends_at) VALUES')).run(id);
    db.prepare("INSERT INTO users (social_id, provider, email, name, picture, created_at) VALUES (?, 'google', ?, 'Olu', '', 0)").run(`google-${id}`, `o@${id}.com`);
    db.prepare("INSERT INTO user_2fa (user_id, secret, enabled) VALUES (?, 's', 1)").run(user(id).id);
    const lead = newLead(id, { at: now - HOUR });
    db.prepare("INSERT INTO chat_logs (client_id, user_message, bot_response, timestamp, session_id) VALUES (?, 'hi', 'yo', ?, ?)").run(id, now - HOUR, `sess-${id}`);
    db.prepare('INSERT INTO email_sequences (lead_id, client_id) VALUES (?, ?)').run(lead, id);
    db.prepare("INSERT INTO lead_messages (lead_id, client_id, direction, body, status, ts) VALUES (?, ?, 'in', 'x', 'sent', 0)").run(lead, id);
    db.prepare("INSERT INTO lead_files (lead_id, client_id, name, size, r2_key, status, ts) VALUES (?, ?, 'a.png', 1, ?, 'stored', 0)").run(lead, id, `leads/${id}/a.png`);
    db.prepare('INSERT INTO chat_alerts (client_id, session_id, lead_id, at, sent, confirmed) VALUES (?, ?, ?, ?, 1, 0)').run(id, `sess-${id}`, lead, now);
    db.prepare('INSERT INTO automations (client_id) VALUES (?)').run(id); db.prepare('INSERT INTO email_templates (client_id) VALUES (?)').run(id); db.prepare('INSERT INTO page_views (site, ts) VALUES (?, 1)').run(id);
    db.prepare("INSERT INTO ai_usage VALUES ('2026-12-01', ?, 'chat', 'm', 1, 1, 1, 0.5, 0)").run(id);
    db.prepare("INSERT INTO lead_files (lead_id, client_id, name, size, r2_key, status, ts) VALUES (?, ?, 'big.zip', 1, '', 'too_big', 0)").run(lead, id); // never stored
    files.add(`leads/${id}/a.png`);
    kv.set(`client:${id}`, JSON.stringify({ companyName: id, mode: 'ai' })); kv.set(`mail:${id}`, SENDER); kv.set(`email_client:o@${id}.com`, id); kv.set(`active_session:${user(id).id}`, 's'); kv.set(`guide_seen:${id}`, '1');
};
const TABLES = ['leads', 'chat_logs', 'email_sequences', 'lead_messages', 'lead_files', 'chat_alerts', 'automations', 'email_templates', 'crm_settings', 'ai_usage', 'billing', 'twofa_resets'];
// What is left of a client, by name: nothing, after a deletion that worked
const left = (id) => [...TABLES.filter(t => { try { return count(t, id); } catch { return false; } }), ...(count('page_views', id, 'site') ? ['page_views'] : []), ...[...files].filter(f => f.includes(`/${id}/`)),
    ...[...kv.keys()].filter(k => !k.startsWith('email_used:') && (k.endsWith(`:${id}`) || k === `email_client:o@${id}.com` || k === `active_session:${user(id).id}`)),
    ...['name', 'picture', 'social_id'].filter(c => user(id)[c]), ...(twoStep(id) ? ['2fa'] : [])].join(' ');

// ── Nothing goes wrong ───────────────────────────────────────────────────────
client('plain'); client('other');
const others = () => left('other');
const before = others();
let [st, j] = await erase('plain');
ok('a deletion leaves nothing of the client', st === 200 && left('plain') === '', `${st} ${left('plain')}`);
ok('it keeps one line that says so, and the address as used', record('plain') === 1 && count('settings_history', 'plain') === 1 && kv.has('email_used:o@plain.com'), record('plain'));
ok('what AI cost stays in the totals, with no name', db.prepare("SELECT cost FROM ai_usage WHERE client_id = '(deleted)'").get()?.cost === 0.5);
ok('it is not in the list any more', !(await listed('plain')));
for (const id of ['default', 'agency_demo']) { [st] = await erase(id); ok(`${id} can't be deleted`, st === 400, st); }

// ── A fault at each step, then a second try ──────────────────────────────────
const FAULTS = {
    files: [() => { failFiles = true; }, 'live'],
    'the record': [() => { failSql = s => /^INSERT INTO settings_history/.test(s); }, 'live'],
    ...Object.fromEntries(['leads', 'chat_logs', 'email_sequences', 'lead_messages', 'chat_alerts', 'automations', 'email_templates', 'page_views'].map(t => [t, [() => { failSql = s => s.startsWith(`DELETE FROM ${t} `); }, 'live']])),
    'the plan row': [() => { failSql = s => s.startsWith('DELETE FROM crm_settings'); }, 'live'],
    'chatbot settings': [() => { failKv = (what, k) => what === 'delete' && k.startsWith('client:'); }, 'gone'],
    'email sender': [() => { failKv = (what, k) => what === 'delete' && k.startsWith('mail:'); }, 'gone'],
    billing: [() => { failSql = s => s.startsWith('DELETE FROM billing '); }, 'gone'],
    'AI costs': [() => { failSql = s => s.startsWith('DELETE FROM ai_usage'); }, 'gone'],
    'two-step sign-in': [() => { failSql = s => /^INSERT INTO user_2fa/.test(s); }, 'gone'],
    'owner data': [() => { failSql = s => /^UPDATE users SET name = ''/.test(s); }, 'gone'],
    'the second look at leads': [() => { let n = 0; failSql = s => s.startsWith('DELETE FROM leads ') && ++n > 1; }, 'gone'],
    session: [() => { failKv = (what, k) => what === 'delete' && k.startsWith('active_session:'); }, 'gone'],
    'looking up the owner': [() => { failSql = s => s.startsWith('SELECT id FROM users WHERE lower(email) = ?'); }, 'gone'],
    'finding whose session it is': [() => { failSql = s => s === 'SELECT id FROM users WHERE lower(email) = ?'; }, 'gone'],
    'sign-in key': [() => { failKv = (what, k) => what === 'delete' && k.startsWith('email_client:'); }, 'gone'],
};
let n = 0;
for (const [what, [fail, then]] of Object.entries(FAULTS)) {
    const id = `fault${++n}`;
    client(id); fail();
    [st, j] = await erase(id);
    failSql = failKv = null; failFiles = false;
    ok(`${what} fails: the deletion says it did not finish, and whether the client still works`, st === 500 && j.unfinished === true && /did not finish/.test(j.error || '') && (then === 'live' ? /can still sign in, but any subscription of theirs is cancelled/ : /no longer works/).test(j.error), `${st} ${JSON.stringify(j)}`);
    if (then === 'live') {
        ok(`${what} fails: the client still works, with their two-step sign-in, and no line says they are deleted`, count('crm_settings', id) === 1 && kv.has(`client:${id}`) && twoStep(id) === 1 && user(id).name === 'Olu' && !!user(id).social_id && kv.has(`email_client:o@${id}.com`) && !record(id), left(id));
        mails.length = 0;
        ok(`${what} fails: their next lead is taken`, await webhook(newLead(id)) === 200 && mails.length === 1, mails.length);
        ok(`${what} fails: the list does not call them deleted`, (await listed(id))?.unfinished === false, JSON.stringify(await listed(id)));
    } else {
        ok(`${what} fails: the list says that the deletion is not finished`, (await listed(id))?.unfinished === true, JSON.stringify(await listed(id)));
        // The second try fails at once: what the first one wrote down must not be taken back
        failSql = s => s.startsWith('DELETE FROM lead_messages');
        [st, j] = await erase(id); failSql = null;
        ok(`${what} fails, and then the second try too: it is still known to be deleted`, st === 500 && /no longer works/.test(j.error) && record(id) >= 1 && (await listed(id))?.unfinished === true, `${st} ${record(id)}`);
    }
    [st] = await erase(id);
    ok(`${what} fails: a later try finishes it`, st === 200 && left(id) === '' && record(id) === 1 && !(await listed(id)), `${st} ${left(id)} ${record(id)}`);
}
// A chatbot that an admin made never had a plan row
kv.set('client:norow', '{}'); newLead('norow');
failSql = s => s.startsWith('DELETE FROM chat_logs'); [st, j] = await erase('norow'); failSql = null;
ok('a chatbot with no plan row still works too, if its deletion fails early', st === 500 && /can still sign in/.test(j.error) && !record('norow') && kv.has('client:norow'), `${j.error} ${record('norow')}`);
[st] = await erase('norow');
ok('and a later try finishes it', st === 200 && !kv.has('client:norow') && !count('leads', 'norow') && record('norow') === 1, st);
ok('no other client was touched', others() === before, others());

// A setting saved while a deletion runs that then fails
client('saving');
onSql = async (sql) => { if (!sql.startsWith('DELETE FROM leads ')) return; onSql = null; await call('POST', '/api/config', { clientId: 'saving', settings: { companyName: 'Saved' } }); throw new Error('storage fault'); };
[st, j] = await erase('saving'); onSql = null;
ok('a setting saved while a deletion fails is kept, with all the others', st === 500 && /can still sign in/.test(j.error) && JSON.parse(kv.get('client:saving') || '{}').companyName === 'Saved' && kv.has('mail:saving') && !record('saving'), `${st} ${kv.get('client:saving')}`);

// ── A visitor is chatting while the client is deleted ────────────────────────
const during = async (id, when) => {
    client(id); mails.length = 0;
    let hook = null;
    onSql = async (sql) => { if (!when.test(sql)) return; onSql = null; hook = [newLead(id)]; db.prepare("INSERT INTO chat_logs (client_id, user_message, bot_response, timestamp, session_id) VALUES (?, 'late', 'yo', ?, 's2')").run(id, Date.now()); hook.push(await webhook(hook[0])); };
    const [status] = await erase(id); onSql = null; await settle();
    return [status, hook?.[1]];
};
for (const [label, when] of [['after the leads went', /^DELETE FROM chat_logs/], ['while the settings go', /^DELETE FROM crm_settings/], ['while the owner\'s data goes', /^INSERT INTO user_2fa/]]) {
    const id = `late${++n}`, [status, hook] = await during(id, when);
    ok(`a lead that arrives ${label} gets no email and does not stay`, status === 200 && hook === 410 && !mails.length && left(id) === '', `${status} ${hook} ${mails.length} ${left(id)}`);
}
// Later still: chatbot-api can read a client's settings for a minute after they were deleted
client('cached'); await erase('cached'); mails.length = 0;
const lateLead = newLead('cached');
db.prepare("INSERT INTO chat_logs (client_id, user_message, timestamp, session_id) VALUES ('cached', 'late', ?, 's3')").run(Date.now());
db.prepare("INSERT INTO ai_usage VALUES ('2026-12-02', 'cached', 'chat', 'm', 1, 1, 1, 0.25, 0)").run();
ok('a lead that arrives just after gets no email', await webhook(lateLead) === 410 && !mails.length, mails.length);
[st] = await call('POST', '/api/webhooks/returning', { leadId: lateLead, sessionId: 's3' }); await settle();
ok('nor is anybody told of a returning visitor', st === 410 && !mails.length, st);
await hourly();
ok('and the hourly job removes it', left('cached') === '', left('cached'));

// ── The hourly job and the webhook leave everybody else alone ────────────────
const wasDeleted = (id, at) => db.prepare(`INSERT INTO settings_history (client_id, ts, actor, store, field, old_value, new_value) VALUES (?, ?, 'admin', 'client', 'client', '"unfinished"', '"deleted"')`).run(id, at);
client('nobot'); wasDeleted('nobot', Date.now() - HOUR); kv.delete('client:nobot'); // the same, for a client whose chatbot has no settings
client('stopped'); wasDeleted('stopped', Date.now() - HOUR); // the worker was cut off right after it wrote the line
client('again'); wasDeleted('again', Date.now() - HOUR); db.exec("DELETE FROM crm_settings WHERE client_id = 'again'"); // a chatbot made again under the ID, before this was refused
mails.length = 0;
const STAY = ['stopped', 'again', 'nobot'], kept = STAY.map(id => count('leads', id) + count('chat_logs', id));
await hourly();
ok('the hourly job leaves a client who has a plan or chatbot settings', STAY.every((id, i) => count('leads', id) + count('chat_logs', id) === kept[i]));
ok('the list calls nobody deleted who has a plan', (await listed('stopped')).unfinished === false && (await listed('nobot')).unfinished === false);
ok('and their leads are taken', await webhook(newLead('stopped')) === 200 && await webhook(newLead('again')) === 200 && mails.length === 2, mails.length);
mails.length = 0; await erase('norow'); db.exec("UPDATE settings_history SET ts = ts - 3600000 WHERE client_id = 'norow'");
ok('a lead for a client deleted an hour ago is still refused', await webhook(newLead('norow')) === 410 && !mails.length, mails.length);
kv.set('mail:default', SENDER); mails.length = 0; wasDeleted('default', Date.now());
ok('so is a lead of the Bytes website, which may have no settings at all', !kv.has('client:default') && await webhook(newLead('default')) === 200 && mails.length === 1, mails.length);

// ── The ID is spent ──────────────────────────────────────────────────────────
[st, j] = await call('POST', '/api/config', { clientId: 'plain', settings: { companyName: 'New' } });
ok('chatbot settings can\'t be saved for the ID of a deleted client', st === 409 && /deleted/.test(j.error || '') && !kv.has('client:plain'), `${st} ${j.error}`);
const testLead = (clientId) => call('POST', '/api/test-lead', { clientId, name: 'T', email: 't@visitor.com' });
[st, j] = await testLead('plain');
ok('nor a test lead', st === 409 && /deleted/.test(j.error || '') && !count('leads', 'plain'), `${st} ${j.error}`);
[st] = await testLead('other');
ok('a test lead for anybody else is saved', st === 200, st);
[st] = await call('POST', '/api/config', { clientId: 'other', settings: { companyName: 'New' } });
ok('and can for anybody else', st === 200, st);
// BytesFX's own IDs are never spent. Its account was deleted once, before that was refused
wasDeleted('agency_demo', Date.now() - HOUR); wasDeleted('default', Date.now() - HOUR);
for (const id of ['agency_demo', 'default']) {
    kv.delete(`client:${id}`); kv.set(`mail:${id}`, SENDER); mails.length = 0;
    ok(`a lead for ${id} is taken`, await webhook(newLead(id)) === 200 && mails.length === 1, mails.length);
    [st] = await testLead(id);
    ok(`and a test lead for ${id}`, st === 200, st);
    const had = count('leads', id); await hourly();
    ok(`the hourly job leaves ${id} alone`, had === 2 + (id === 'default') && count('leads', id) === had, `${had} ${count('leads', id)}`);
    ok(`and the list says nothing of ${id}`, !(await listed(id))?.unfinished);
}
[st] = await call('POST', '/api/config', { clientId: 'agency_demo', settings: { companyName: 'BytesFX' } }); // the website's own are saved on another page
ok('settings for BytesFX\'s account are saved', st === 200 && kv.has('client:agency_demo'), st);
[st] = await call('POST', '/api/test-lead', { name: 'T', email: 't2@visitor.com' });
ok('a test lead with no client chosen goes to BytesFX', st === 200, st);
// A second person signs in with the same Google account: nothing of the first is found by its number
ok('an owner\'s record is kept without the number Google gave', user('plain').social_id === null && user('late' + n).social_id === null);
