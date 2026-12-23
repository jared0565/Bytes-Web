// A plan an admin sets by hand always ends with the chatbot that plan includes, whatever else is being saved at
// that moment: an owner's own save, a website list, the job that ends trials. And a lower mode an admin chose
// stays, also for clients from before the plan row carried a mark (see saveClientConfig).
import { DatabaseSync } from 'node:sqlite';
const mod = await import('./src/index.js');
const I = mod.__internals;
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
const DAY = 86400000, now = Date.now();
const db = new DatabaseSync(':memory:');
// The plan table as it is in production today: no mark in it
db.exec(`CREATE TABLE crm_settings (client_id TEXT PRIMARY KEY, default_campaign_mode TEXT, auto_approve_campaigns INTEGER, plan TEXT DEFAULT 'free', trial_started_at INTEGER DEFAULT 0, trial_ends_at INTEGER DEFAULT 0);
CREATE TABLE leads (id INTEGER PRIMARY KEY, client_id TEXT, name TEXT, email TEXT, is_verified INTEGER, verification_token TEXT, pipeline_stage TEXT, timestamp INTEGER, updated_at INTEGER);
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE, created_at INTEGER);`);
let onSql = null, dbFails = null, failOnce = false;
const prep = (sql) => {
    let a = [];
    const go = async (f) => { await onSql?.(sql); if (dbFails?.test(sql)) { if (failOnce) dbFails = null; throw new Error('D1 fault'); } return f(); };
    const o = {
        bind: (...x) => { a = x; return o; },
        all: () => go(() => ({ results: db.prepare(sql).all(...a) })),
        first: () => go(() => db.prepare(sql).get(...a) ?? null),
        run: () => go(() => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }),
    };
    return o;
};
const kv = new Map([['migr:bot-modes-v1', '1']]);
const KV = {
    get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); },
    getWithMetadata: async k => ({ value: kv.get(k) ?? null, metadata: null }),
    list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }),
};
const env = { DB: { prepare: prep, batch: async s => { for (const x of s) await x.run(); } }, JWT_SECRET: 'x', OAUTH_TOKENS: KV, CLIENT_SETTINGS: KV };
const realGet = KV.get, realPut = KV.put;
const client = (id, plan = 'free', cfg = {}, trialEnds = 0) => {
    db.prepare("INSERT INTO crm_settings (client_id, default_campaign_mode, auto_approve_campaigns, plan, trial_started_at, trial_ends_at) VALUES (?, 'ai', 0, ?, ?, ?)").run(id, plan, trialEnds ? now - DAY : 0, trialEnds);
    db.prepare('INSERT INTO users (email, created_at) VALUES (?, 0)').run(`o@${id}.com`);
    kv.set(`client:${id}`, JSON.stringify({ mode: 'scripted', showBranding: true, allowedDomains: [`${id}.com`], ...cfg }));
};
const cfgOf = (id) => JSON.parse(kv.get(`client:${id}`) || 'null');
const planOf = (id) => db.prepare('SELECT plan FROM crm_settings WHERE client_id = ?').get(id)?.plan;
const call = async (who, method, path, body) => {
    const t = await mod.signJWT(who === 'admin' ? { role: 'admin' } : { role: 'client', clientId: who, userId: 1 }, 'x');
    const r = await mod.__app.fetch(new Request('http://x' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
    return [r.status, await r.json().catch(() => ({}))];
};
const setPlan = (id, body) => call('admin', 'POST', `/api/admin/clients/${id}/plan`, body);
const own = (id, settings) => call(id, 'POST', '/api/config', { settings });
// The first read of a client's settings answers with what was stored before `meanwhile` ran
const afterRead = (id, meanwhile) => { KV.get = async (k) => { if (k !== `client:${id}`) return realGet(k); KV.get = realGet; const v = await realGet(k); await meanwhile(); return v; }; };
// `meanwhile` runs just before a client's settings are first written
const beforeWrite = (id, meanwhile) => { KV.put = async (k, v) => { if (k === `client:${id}`) { KV.put = realPut; await meanwhile(); } return realPut(k, v); }; };
const onceOn = (re, f) => { onSql = async (sql) => { if (re.test(sql)) { onSql = null; await f(); } }; };
const part = async (name, f) => { try { await f(); } catch (e) { ok(`${name}: no error`, false, e.stack?.split('\n').slice(0, 2).join(' ')); } finally { KV.get = realGet; KV.put = realPut; onSql = null; dbFails = null; } };
let st, j;
const show = (id) => `${planOf(id)} ${JSON.stringify(cfgOf(id))}`;

await part('a fault while the column is added', async () => {
    client('col1');
    dbFails = /plan_mark/;
    [st] = await setPlan('col1', { plan: 'pro' });
    const after = planOf('col1');
    dbFails = null;
    ok('a fault while the mark\'s column is being added changes no plan', st === 500 && after === 'free', `${st} ${after}`);
    [st] = await setPlan('col1', { plan: 'pro' });
    ok('  and the next try works', st === 200 && planOf('col1') === 'pro' && cfgOf('col1').mode === 'ai', `${st} ${show('col1')}`);
});

await part('an owner\'s save', async () => {
    client('read1');
    afterRead('read1', () => setPlan('read1', { plan: 'business' }));
    [st] = await own('read1', { companyName: 'New name' });
    ok('a plan set while the owner is saving keeps its AI Plus chatbot, and the owner\'s change', st === 200 && planOf('read1') === 'business' && cfgOf('read1').mode === 'ai_plus' && cfgOf('read1').companyName === 'New name', show('read1'));
    client('write1');
    beforeWrite('write1', () => setPlan('write1', { plan: 'pro' }));
    await own('write1', { companyName: 'New name' });
    ok('also when it is set as the save is being written', planOf('write1') === 'pro' && cfgOf('write1').mode === 'ai' && cfgOf('write1').companyName === 'New name', show('write1'));
    client('gap1');
    // The plan is in the database and the settings have not followed yet
    onceOn(/^SELECT plan, trial_started_at, trial_ends_at FROM crm_settings/, () => {});
    let done;
    onSql = async (sql) => { if (/^INSERT INTO settings_history/.test(sql) && planOf('gap1') === 'pro') { onSql = null; await (done = own('gap1', { companyName: 'Gap' })); } };
    await setPlan('gap1', { plan: 'pro' });
    ok('also when it lands between the plan and the settings', !!done && cfgOf('gap1').mode === 'ai' && cfgOf('gap1').companyName === 'Gap', show('gap1'));
    client('sites1');
    afterRead('sites1', () => setPlan('sites1', { plan: 'pro' }));
    [st] = await call('sites1', 'POST', '/api/installations', { allowedDomains: ['sites1.com'] });
    ok('also when the owner is saving their websites', st === 200 && cfgOf('sites1').mode === 'ai', `${st} ${show('sites1')}`);
});

await part('others saving meanwhile', async () => {
    client('three1');
    // The owner's save is written with old settings. While it waits to put that right, an admin picks a lower
    // mode and the owner saves a booking link in another tab
    let puts = 0;
    KV.put = async (k, v) => {
        if (k !== 'client:three1' || puts++) return realPut(k, v);
        await setPlan('three1', { plan: 'business' });
        await realPut(k, v);
        setTimeout(async () => {
            await call('admin', 'POST', '/api/config', { clientId: 'three1', settings: { mode: 'ai' } });
            await own('three1', { bookingUrl: 'https://cal.example/x' });
        }, 100);
    };
    await own('three1', { companyName: 'First' });
    KV.put = realPut;
    let c = cfgOf('three1');
    ok('a save that puts itself right keeps what others saved meanwhile', c.companyName === 'First' && c.bookingUrl === 'https://cal.example/x' && c.mode === 'ai', show('three1'));
    client('three2', 'free', { companyName: 'Old', bookingUrl: 'https://cal.example/old' });
    afterRead('three2', async () => { await setPlan('three2', { plan: 'business' }); await call('admin', 'POST', '/api/config', { clientId: 'three2', settings: { mode: 'ai', bookingUrl: '' } }); });
    await own('three2', { companyName: 'New' });
    c = cfgOf('three2');
    ok('a plan and a lower mode, both set during a save, both stay', planOf('three2') === 'business' && c.mode === 'ai' && c.companyName === 'New' && !c.bookingUrl, show('three2'));
    client('three3', 'business', { mode: 'ai_plus' });
    await setPlan('three3', { plan: 'business' });
    // The owner's change was allowed by the plan they had; an admin has since taken it away and saved again
    afterRead('three3', async () => { await setPlan('three3', { plan: 'free' }); await call('admin', 'POST', '/api/config', { clientId: 'three3', settings: { companyName: 'Adm' } }); });
    await own('three3', { widgetName: 'Ours', showBranding: false });
    c = cfgOf('three3');
    ok('an extra of the old plan is not saved over the new one', c.mode === 'scripted' && !c.widgetName && c.showBranding === true && c.companyName === 'Adm', show('three3'));
});

await part('a plan taken away in full during a save', async () => {
    const downgraded = async (id, save) => {
        client(id, 'free'); await setPlan(id, { plan: 'business' });
        // Just after the save's first look at the plan: the next thing it does waits for the whole downgrade
        const realPrep = env.DB.prepare; let hit = false;
        env.DB.prepare = (sql) => { const o = realPrep(sql); if (hit || !/^SELECT plan, trial_started_at, trial_ends_at FROM crm_settings/.test(sql)) return o; hit = true; const first = o.first; o.first = async () => { const r = await first(); env.DB.prepare = realPrep; await setPlan(id, { plan: 'free' }); return r; }; return o; };
        const r = await save(); env.DB.prepare = realPrep; return r;
    };
    await downgraded('gone1', () => own('gone1', { widgetName: 'Ours', showBranding: false }));
    ok('the settings saved are fitted to the plan they have now', cfgOf('gone1').mode === 'scripted' && !cfgOf('gone1').widgetName && cfgOf('gone1').showBranding === true, show('gone1'));
    [st] = await downgraded('gone2', () => call('gone2', 'POST', '/api/installations', { allowedDomains: ['a.com', 'b.com', 'c.com'] }));
    ok('so is a list of websites', st === 200 && planOf('gone2') === 'free' && cfgOf('gone2').allowedDomains.join() === 'a.com', `${st} ${show('gone2')}`);
});

await part('there and back', async () => {
    client('back1', 'free');
    await setPlan('back1', { plan: 'business' });
    afterRead('back1', async () => { await setPlan('back1', { plan: 'free' }); await setPlan('back1', { plan: 'business' }); });
    kv.set('client:back1', JSON.stringify({ ...cfgOf('back1'), mode: 'scripted' }));
    await own('back1', { companyName: 'X' });
    ok('a save from before a plan was taken away and given again is fitted to it', cfgOf('back1').mode === 'ai_plus', show('back1'));
    client('down1', 'free');
    await setPlan('down1', { plan: 'business' });
    kv.set('client:down1', JSON.stringify({ ...cfgOf('down1'), widgetName: 'Ours', showBranding: false, allowedDomains: ['a.com', 'b.com', 'c.com'] }));
    beforeWrite('down1', () => setPlan('down1', { plan: 'free' }));
    await own('down1', { companyName: 'X' });
    ok('a plan taken away during a save takes its extras with it', cfgOf('down1').mode === 'scripted' && !cfgOf('down1').widgetName && cfgOf('down1').showBranding === true && cfgOf('down1').allowedDomains.length === 1, show('down1'));
});

await part('the job that ends trials', async () => {
    const job = () => I.handleVerificationCron(env);
    client('job1', 'free', { mode: 'ai' }, now - 1000);
    afterRead('job1', () => setPlan('job1', { plan: 'pro' }));
    await job();
    ok('a plan set while the job that ends trials is saving keeps the AI chatbot', planOf('job1') === 'pro' && cfgOf('job1').mode === 'ai', show('job1'));
    client('job2', 'free', { mode: 'ai' }, now - 1000);
    // The job has picked its clients; the plan is set and its settings fitted before the job reads them
    KV.get = async (k) => { if (k === 'client:job2') { KV.get = realGet; await setPlan('job2', { plan: 'pro' }); } return realGet(k); };
    await job();
    ok('also when the settings the job reads are already the new plan\'s', planOf('job2') === 'pro' && cfgOf('job2').mode === 'ai', show('job2'));
    client('job3', 'free', { mode: 'ai' }, now - 1000);
    KV.get = async (k) => { if (k === 'client:job3') { KV.get = realGet; await setPlan('job3', { extendTrialDays: 7 }); } return realGet(k); };
    await job();
    ok('also when the trial is extended', cfgOf('job3').mode === 'ai', show('job3'));
    client('job4', 'free', { mode: 'ai' }, now - 1000);
    await job();
    ok('a trial that has ended still moves to the scripted chatbot', cfgOf('job4').mode === 'scripted' && cfgOf('job4').showBranding === true, show('job4'));
    client('job5', 'free', { mode: 'scripted' }, now - 1000);
    await setPlan('job5', { extendTrialDays: 1 });
    const inTrial = cfgOf('job5').mode;
    db.prepare("UPDATE crm_settings SET trial_ends_at = ? WHERE client_id = 'job5'").run(now - 1);
    await job();
    ok('so does an extended one when it ends', inTrial === 'ai' && cfgOf('job5').mode === 'scripted', `${inTrial} ${show('job5')}`);
    await own('job5', { companyName: 'X' });
    ok('  and the owner\'s next save leaves it there', cfgOf('job5').mode === 'scripted', show('job5'));
});

await part('a mode an admin chose', async () => {
    client('old1', 'business', { mode: 'ai' });
    await own('old1', { companyName: 'X' });
    ok('a lower mode on a client from before the mark stays through a save', cfgOf('old1').mode === 'ai', show('old1'));
    client('low1');
    await setPlan('low1', { plan: 'business' });
    [st] = await call('admin', 'POST', '/api/config', { clientId: 'low1', settings: { mode: 'ai' } });
    await own('low1', { companyName: 'X' });
    await I.enforcePlanLimits(env); await I.handleVerificationCron(env);
    ok('one chosen after the plan was set stays through a save and the jobs', st === 200 && cfgOf('low1').mode === 'ai', show('low1'));
    client('low2');
    const before = kv.get('client:low2');
    await setPlan('low2', { plan: 'pro' });
    KV.get = async (k) => k === 'client:low2' ? before : realGet(k); // a store that is behind
    await call('admin', 'POST', '/api/config', { clientId: 'low2', settings: { mode: 'scripted' } });
    KV.get = realGet;
    ok('also when the settings it was saved over were still the old plan\'s', cfgOf('low2').mode === 'scripted', show('low2'));
    client('low3', 'business', { mode: 'ai_plus' });
    afterRead('low3', () => setPlan('low3', { plan: 'pro' }));
    await call('admin', 'POST', '/api/config', { clientId: 'low3', settings: { mode: 'ai_plus' } });
    ok('one chosen for a plan that has just been changed gives way to the new plan', cfgOf('low3').mode === 'ai', show('low3'));
    client('low4', 'business', { mode: 'ai_plus' });
    // The plan changes just after the admin's save has read it
    onSql = async (sql) => { if (/^SELECT plan, trial_started_at, trial_ends_at FROM crm_settings/.test(sql)) onSql = async () => { onSql = null; await setPlan('low4', { plan: 'pro' }); }; };
    await call('admin', 'POST', '/api/config', { clientId: 'low4', settings: { mode: 'ai_plus' } });
    ok('  also when the plan changes just after the save has read it', planOf('low4') === 'pro' && cfgOf('low4').mode === 'ai', show('low4'));
    client('trial1', 'free', { mode: 'ai' }, now + DAY);
    await own('trial1', { companyName: 'X' });
    ok('a save during a trial keeps the AI chatbot', cfgOf('trial1').mode === 'ai', show('trial1'));
    client('camp1', 'business', { mode: 'ai' });
    await call('camp1', 'POST', '/api/crm-settings', { default_campaign_mode: 'manual' });
    await own('camp1', { companyName: 'X' });
    ok('saving the campaign settings does not count as a plan change', cfgOf('camp1').mode === 'ai', show('camp1'));
});

await part('the mark itself', async () => {
    client('once1');
    await setPlan('once1', { plan: 'pro' });
    const mark = db.prepare("SELECT plan_mark FROM crm_settings WHERE client_id = 'once1'").get().plan_mark;
    let writes = 0;
    KV.put = async (k, v) => { if (k === 'client:once1') writes++; return realPut(k, v); };
    await own('once1', { companyName: 'X' });
    KV.put = realPut;
    ok('the settings carry the mark they were fitted to, so the next save is written once', !!mark && cfgOf('once1').planMark === mark && writes === 1, `${mark} ${cfgOf('once1').planMark} ${writes}`);
    [, j] = await call('low1', 'GET', '/api/config');
    const [, hist] = [0, db.prepare('SELECT DISTINCT field FROM settings_history').all().map(r => r.field)];
    const [, camp] = await call('low1', 'GET', '/api/crm-settings');
    ok('nor in the campaign settings an owner reads', camp.plan === 'business' && !('plan_mark' in camp), JSON.stringify(camp));
    ok('the mark stays inside: not in what an owner reads, nor in the history', !!cfgOf('low1').planMark && !('planMark' in j) && !hist.some(f => /mark/i.test(f)), `${JSON.stringify(j).slice(0, 200)} ${hist}`);
    kv.set('client:plain', JSON.stringify({ mode: 'ai' }));
    [st] = await call('admin', 'POST', '/api/config', { clientId: 'plain', settings: { companyName: 'Plain' } });
    ok('a chatbot with no plan row is saved as it is', st === 200 && cfgOf('plain').companyName === 'Plain' && cfgOf('plain').mode === 'ai', `${st} ${JSON.stringify(cfgOf('plain'))}`);
    client('fault2');
    await setPlan('fault2', { plan: 'pro' });
    dbFails = /^SELECT plan_mark/; failOnce = true;
    [st] = await call('admin', 'POST', '/api/config', { clientId: 'fault2', settings: { mode: 'scripted' } });
    dbFails = null; failOnce = false;
    const kept = cfgOf('fault2').mode;
    ok('a mode an admin chooses is saved, or refused with an error: never swapped for another', st === 500 || kept === 'scripted', `${st} ${kept}`);
    client('sync1');
    // A second plan change, just after the first has read the plan to fit the settings to
    let seen = 0;
    const realPrep = env.DB.prepare;
    env.DB.prepare = (sql) => { const o = realPrep(sql); if (!/^SELECT plan, trial_started_at, trial_ends_at FROM crm_settings/.test(sql) || planOf('sync1') !== 'business') return o; const first = o.first; o.first = async () => { const r = await first(); if (++seen === 2) { env.DB.prepare = realPrep; await setPlan('sync1', { plan: 'pro' }); } return r; }; return o; };
    await setPlan('sync1', { plan: 'business' });
    env.DB.prepare = realPrep;
    ok('of two plan changes at once, the settings fit the one that stands', seen === 2 && planOf('sync1') === 'pro' && cfgOf('sync1').mode === 'ai', `${seen} ${show('sync1')}`);
    client('fault1', 'business', { mode: 'ai' });
    dbFails = /SELECT plan_mark/;
    [st] = await own('fault1', { companyName: 'Saved' });
    dbFails = null;
    ok('a mark that cannot be read does not stop a save', st === 200 && cfgOf('fault1').companyName === 'Saved' && cfgOf('fault1').mode === 'ai', `${st} ${show('fault1')}`);
});
