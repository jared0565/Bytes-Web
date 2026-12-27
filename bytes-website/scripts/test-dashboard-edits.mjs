// Work done in the dashboard must not be lost, or saved over something else.
//
// The campaign window is one set of fields for every lead. A failed load, or an answer that came back after
// another lead was opened, left one lead's emails under another lead's name, and saving wrote over them.
// The list of websites is replaced whole by each save, so a list that never loaded wiped the saved one.
// A proposal being edited was replaced by the saved draft at the next refresh, a minute later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeCampaignWindow } from '../public/dashboard/campaign-window.js';
import { makeDomainList } from '../public/dashboard/domain-list.js';
import { makeProposalEdits, proposalWords } from '../public/dashboard/proposal-edits.js';

const dash = (f) => readFileSync(new URL(`../public/dashboard/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function element() {
  const classes = new Set();
  return {
    append(x) { this.children.push(x); },
    value: '', disabled: false, innerText: '', textContent: '', innerHTML: '', style: {}, dataset: {}, listeners: {}, children: [],
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle(c, on) { (on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c); } },
    addEventListener(type, f) { this.listeners[type] = f; }, appendChild(x) { this.children.push(x); }, querySelectorAll: () => [],
  };
}
function fakePage() {
  const els = new Map();
  const byId = (id) => { if (!els.has(id)) els.set(id, element()); return els.get(id); };
  return { byId, document: { getElementById: byId, createElement: element, querySelectorAll: () => [], addEventListener() {} } };
}
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
const settle = () => new Promise(r => setTimeout(r, 5));

// ── Campaign window ──────────────────────────────────────────────────────────
const LEADS = { 1: { name: 'Priya', email: 'priya@x.com', is_verified: 1 }, 2: { name: 'Sam', email: 'sam@x.com', is_verified: 1 } };
const emails = (lead) => [{ id: lead * 10, email_number: 1, subject: `For lead ${lead}`, body: `Body ${lead}`, status: 'draft' }];

// `answer(url, options)` plays the server; a test can hold an answer back by returning a promise
function campaign({ answer, freeLocked = false } = {}) {
  const p = fakePage(), calls = [];
  let inserted = 0;
  const win = makeCampaignWindow({
    document: p.document, API_BASE: 'API', escapeHtml: String, applyModalPlanState() {}, confirm: () => true, isFreeLocked: () => freeLocked,
    leadById: (id) => LEADS[id], loadLeads: () => calls.push('loadLeads'), showUpgradeModal() {},
    apiFetch: async (url, opts = {}) => {
      const call = { method: opts.method || 'GET', url: url.replace('API/api/', ''), body: opts.body ? JSON.parse(opts.body) : null };
      calls.push(call);
      return (await answer?.(call)) || (call.method === 'GET' ? reply(200, emails(Number(url.split('=')[1]))) : reply(200, { success: true, id: call.body.id || 900 + (++inserted) }));
    },
  });
  win.wireCampaignWindow();
  const click = (id) => p.byId(id).listeners.click();
  const canSave = () => !p.byId('save-sequence-btn').classList.contains('hidden');
  const shown = () => p.byId('sequence-editor-container').innerHTML;
  // What the owner sees in the fields: the fake page does not build them from the HTML
  const type = (subject, body, i = 0) => { p.byId(`seq-subject-${i}`).value = subject; p.byId(`seq-body-${i}`).value = body; };
  const puts = () => calls.filter(c => c.method === 'PUT').map(c => c.body);
  return { ...p, win, calls, click, canSave, shown, type, puts, status: () => p.byId('sequence-status').innerText };
}

test('campaign window: a lead\'s emails load, save for that lead, and the window says whose they are', async () => {
  const c = campaign();
  await c.win.openSequenceModal('1');
  assert.match(c.shown(), /For lead 1/);
  assert.equal(c.byId('sequence-lead').textContent, 'To Priya (priya@x.com)');
  assert.ok(c.canSave());
  c.type('New subject', 'New body');
  await c.click('save-sequence-btn');
  assert.deepEqual(c.puts(), [{ id: 10, leadId: 1, email_number: 1, subject: 'New subject', body: 'New body' }]);
  assert.equal(c.status(), 'Drafts saved successfully.');
});

for (const [what, bad] of [['a server error', () => reply(500, { error: 'Failed' })], ['no connection', () => { throw new TypeError('Failed to fetch'); }]]) {
  test(`campaign window: after ${what}, the last lead's emails are gone and nothing can be saved`, async () => {
    let fail = false;
    const c = campaign({ answer: (call) => (fail && call.method === 'GET' && call.url.startsWith('sequences') ? bad() : null) });
    await c.win.openSequenceModal(1);
    fail = true;
    await c.win.openSequenceModal(2);
    assert.doesNotMatch(c.shown(), /For lead 1/);
    assert.equal(c.canSave(), false);
    assert.match(c.status(), /could not be loaded/);
    assert.equal(c.calls.filter(x => x.url === 'generate-sequence').length, 0, 'a failed load is not "no emails yet": no AI draft is ordered');
    // Manual, + Add Step and a template must not bring an empty form to save either
    c.click('toggle-manual');
    assert.ok(c.byId('add-manual-step-btn').classList.contains('hidden'), 'no button that would do nothing');
    c.click('add-manual-step-btn'); await c.click('toggle-rule');
    assert.equal(c.canSave(), false);
    await c.click('save-sequence-btn');
    assert.deepEqual(c.puts(), []);
    // Try again
    fail = false;
    await c.click('sequence-retry');
    assert.match(c.shown(), /For lead 2/);
    assert.ok(c.canSave());
    c.click('toggle-manual');
    assert.equal(c.byId('add-manual-step-btn').classList.contains('hidden'), false);
  });
}

test('campaign window: an answer that arrives after another lead was opened is not shown under it', async () => {
  let release;
  const c = campaign({ answer: (call) => (call.url === 'sequences?leadId=1' ? new Promise(r => { release = () => r(reply(200, emails(1))); }) : null) });
  const first = c.win.openSequenceModal(1);
  await settle();
  await c.win.openSequenceModal(2);
  release(); await first;
  assert.match(c.shown(), /For lead 2/);
  assert.doesNotMatch(c.shown(), /For lead 1/);
});

test('campaign window: an AI draft that arrives late stays with its own lead, and is ordered once', async () => {
  let release, drafted = false;
  const c = campaign({ answer: (call) => {
    if (call.url === 'generate-sequence') return new Promise(r => { release = () => { drafted = true; r(reply(200, {})); }; });
    if (call.url === 'sequences?leadId=1' && !drafted) return reply(200, []);
    return null;
  } });
  const first = c.win.openSequenceModal(1);
  await settle();
  // While it is being written there is no empty form to fill in: the draft would replace it
  c.click('toggle-manual');
  assert.equal(c.canSave(), false);
  await c.win.openSequenceModal(2);
  const again = c.win.openSequenceModal(1);
  await settle();
  assert.equal(c.calls.filter(x => x.url === 'generate-sequence').length, 1, 'reopening waits for the draft already on its way');
  await c.win.openSequenceModal(2);
  release(); await Promise.all([first, again]);
  assert.match(c.shown(), /For lead 2/);
});

test('campaign window: a lead with no emails can be written to by hand when the AI draft fails', async () => {
  const c = campaign({ answer: (call) => (call.url === 'generate-sequence' ? reply(500, {}) : call.method === 'GET' ? reply(200, []) : null) });
  await c.win.openSequenceModal(1);
  assert.equal(c.status(), 'Failed to generate sequence via AI.');
  c.click('toggle-manual');
  assert.ok(c.canSave());
  assert.match(c.shown(), /Email 1/);
});

test('campaign window: the Free plan starts with one empty email', async () => {
  const c = campaign({ freeLocked: true, answer: (call) => (call.method === 'GET' ? reply(200, []) : null) });
  await c.win.openSequenceModal(1);
  assert.ok(c.canSave());
  assert.equal(c.calls.length, 1, 'no AI draft is asked for');
});

test('campaign window: Save and Approve stay with the lead they were pressed for', async () => {
  let release;
  const c = campaign({ answer: (call) => (call.method === 'PUT' ? new Promise(r => { release = () => r(reply(200, {})); }) : null) });
  await c.win.openSequenceModal(1);
  c.type('Priya subject', 'Priya body');
  const approving = c.click('approve-sequence-btn');
  await settle();
  await c.win.openSequenceModal(2);
  c.type('Sam subject', 'Sam body');
  release(); await approving;
  assert.deepEqual(c.puts(), [{ id: 10, leadId: 1, email_number: 1, subject: 'Priya subject', body: 'Priya body' }]);
  assert.deepEqual(c.calls.find(x => x.url === 'sequences/approve').body, { leadId: 1 }, 'lead 1 is approved, not the one now open');
  assert.match(c.shown(), /For lead 2/);
  assert.ok(c.canSave(), 'lead 2 is still a draft');
});

// An email saved without its number is added as a new one, so the lead would get it twice
test('campaign window: an email written by hand is added once, however often it is saved', async () => {
  let fail = null;
  const c = campaign({ freeLocked: true, answer: (call) => (call.method === 'GET' ? reply(200, []) : call.body.email_number === fail ? reply(500, {}) : null) });
  await c.win.openSequenceModal(1);
  c.type('One', 'Body');
  c.click('add-manual-step-btn');
  c.type('Two', 'Body', 1);
  // Pressed twice, quickly
  await Promise.all([c.click('save-sequence-btn'), c.click('save-sequence-btn')]);
  assert.deepEqual(c.puts().map(x => [x.id, x.email_number]), [[undefined, 1], [undefined, 2]]);
  await c.click('save-sequence-btn');
  assert.deepEqual(c.puts().slice(2).map(x => x.id), [901, 902]);
  // The second one fails: pressing Save again must not add the first again
  c.click('add-manual-step-btn'); c.click('add-manual-step-btn');
  c.type('Three', 'B', 2); c.type('Four', 'B', 3);
  fail = 4;
  await c.click('save-sequence-btn');
  assert.equal(c.status(), 'Error saving drafts.');
  fail = null;
  await c.click('save-sequence-btn');
  assert.deepEqual(c.puts().slice(-4).map(x => x.id), [901, 902, 903, undefined]);
});

test('campaign window: an answer that does not say the new number stops a second save', async () => {
  const c = campaign({ freeLocked: true, answer: (call) => (call.method === 'GET' ? reply(200, []) : reply(200, { success: true })) });
  await c.win.openSequenceModal(1);
  c.type('One', 'Body');
  await c.click('save-sequence-btn');
  assert.match(c.status(), /are saved, but/);
  await c.click('save-sequence-btn');
  assert.equal(c.puts().length, 1);
});

test('campaign window: a slow first answer does not replace what was typed after reopening the same lead', async () => {
  let release, asked = 0;
  const c = campaign({ answer: (call) => (call.method === 'GET' && ++asked === 1 ? new Promise(r => { release = () => r(reply(200, [{ ...emails(1)[0], subject: 'Slow answer' }])); }) : null) });
  const first = c.win.openSequenceModal(1);
  await settle();
  await c.win.openSequenceModal(1);
  release(); await first;
  assert.doesNotMatch(c.shown(), /Slow answer/);
});

const TEMPLATE = { id: 1, name: 'Two emails', steps_json: JSON.stringify([1, 2].map(n => ({ email_number: n, subject: `Template ${n}`, body: 'Hi' }))) };
test('campaign window: the template tab keeps what was written until a template is chosen', async () => {
  const c = campaign({ freeLocked: true, answer: (call) => (call.url === 'templates' ? reply(200, [TEMPLATE]) : call.method === 'GET' ? reply(200, []) : null) });
  await c.win.openSequenceModal(1);
  c.type('By hand', 'Body');
  await c.click('toggle-rule');
  await c.click('save-sequence-btn');
  assert.deepEqual(c.puts().map(x => x.subject), ['By hand']);
});

test('campaign window: a template takes the place of the lead\'s drafts, and leaves an approved campaign alone', async () => {
  let status = 'draft';
  const c = campaign({ answer: (call) => (call.url === 'templates' ? reply(200, [TEMPLATE]) : call.method === 'GET' ? reply(200, emails(1).map(e => ({ ...e, status }))) : null) });
  const choose = () => c.byId('template-select').listeners.change({ target: { value: '1' } });
  await c.win.openSequenceModal(1);
  await c.click('toggle-rule');
  choose();
  c.type('Template 1', 'Hi'); c.type('Template 2', 'Hi', 1);
  await c.click('save-sequence-btn');
  assert.deepEqual(c.puts().map(x => [x.id, x.subject]), [[10, 'Template 1'], [undefined, 'Template 2']], 'draft 1 is replaced, not joined by a second email 1');
  status = 'approved';
  await c.win.openSequenceModal(1);
  await c.click('toggle-rule');
  choose();
  assert.equal(c.canSave(), false);
});

test('campaign window: a template does not bring back the old text of a draft past its end', async () => {
  const three = [1, 2, 3].map(n => ({ id: 10 + n, email_number: n, subject: `Old ${n}`, body: 'Old', status: 'draft' }));
  const c = campaign({ answer: (call) => (call.url === 'templates' ? reply(200, [TEMPLATE]) : call.method === 'GET' ? reply(200, three) : null) });
  const choose = () => c.byId('template-select').listeners.change({ target: { value: '1' } });
  await c.win.openSequenceModal(1);
  await c.click('toggle-rule');
  c.type('Old 1', 'Old'); c.type('Old 2', 'Old', 1); c.type('Mine', 'Saved', 2);
  await c.click('save-sequence-btn');
  choose();
  assert.match(c.shown(), /Template 2[\s\S]*Mine[\s\S]*Saved/);
  assert.doesNotMatch(c.shown(), /Old 3/);
  c.type('Mine', 'Typed, not saved', 2);
  choose();
  assert.match(c.shown(), /Typed, not saved/);
});

test('campaign window: once approved, nothing opens the emails for editing again', async () => {
  const c = campaign({ answer: (call) => (call.url === 'templates' ? reply(200, [TEMPLATE]) : null) });
  await c.win.openSequenceModal(1);
  c.type('Final', 'Body');
  await c.click('approve-sequence-btn');
  const saved = c.puts().length;
  await c.click('toggle-rule');
  c.byId('template-select').listeners.change({ target: { value: '1' } });
  assert.equal(c.canSave(), false);
  c.click('toggle-manual'); c.click('add-manual-step-btn');
  assert.equal(c.canSave(), false);
  await c.click('save-sequence-btn');
  assert.equal(c.puts().length, saved);
});

test('campaign window: Approve pressed while a save is running says so', async () => {
  let release;
  const c = campaign({ answer: (call) => (call.method === 'PUT' ? new Promise(r => { release = () => r(reply(200, { id: 10 })); }) : null) });
  await c.win.openSequenceModal(1);
  const first = c.click('save-sequence-btn');
  await settle();
  await c.click('approve-sequence-btn');
  assert.match(c.status(), /Still saving/);
  release(); await first;
  assert.equal(c.calls.filter(x => x.url === 'sequences/approve').length, 0);
});

// The first save of a new email is still on its way, so the page does not know its number yet
function slowFirstSave() {
  const rows = [];
  let release;
  const c = campaign({ freeLocked: true, answer: (call) => {
    if (call.url === 'templates') return reply(200, [TEMPLATE]);
    if (call.method === 'GET') return reply(200, rows.map(r => ({ ...r })));
    if (call.method !== 'PUT') return null;
    const added = () => { const row = { id: 900 + rows.length, status: 'draft', ...JSON.parse(JSON.stringify(call.body)) }; rows.push(row); return reply(200, { success: true, id: row.id }); };
    if (call.body.id) return null;
    return rows.length || release ? added() : new Promise(r => { release = () => r(added()); });
  } });
  return { c, rows, release: () => release() };
}

test('campaign window: a template chosen while a new email is being saved does not add it twice', async () => {
  const { c, rows, release } = slowFirstSave();
  const choose = () => { c.byId('template-select').value = '1'; c.byId('template-select').listeners.change({ target: c.byId('template-select') }); };
  await c.win.openSequenceModal(1);
  await c.click('toggle-rule');
  c.type('By hand', 'Body');
  const first = c.click('save-sequence-btn');
  await settle();
  choose();
  assert.match(c.status(), /Still saving/);
  assert.equal(c.byId('template-select').value, '', 'so the same template can be chosen again');
  release(); await first;
  choose();
  c.type('Template 1', 'Hi'); c.type('Template 2', 'Hi', 1);
  await c.click('save-sequence-btn');
  assert.deepEqual(rows.map(r => r.email_number), [1, 2]);
});

test('campaign window: reopening a lead waits for its emails that are still being saved', async () => {
  const { c, rows, release } = slowFirstSave();
  await c.win.openSequenceModal(1);
  c.type('By hand', 'Body');
  const first = c.click('save-sequence-btn');
  await settle();
  const again = c.win.openSequenceModal(1);
  await settle();
  release(); await Promise.all([first, again]);
  assert.match(c.shown(), /By hand/);
  await c.click('save-sequence-btn');
  assert.equal(rows.length, 1);
});

test('campaign window: with no emails, Save and Approve do nothing and say so', async () => {
  const c = campaign({ answer: (call) => (call.url === 'generate-sequence' ? reply(500, {}) : call.method === 'GET' ? reply(200, []) : null) });
  await c.win.openSequenceModal(1);
  await c.click('approve-sequence-btn');
  assert.equal(c.calls.filter(x => x.url === 'sequences/approve').length, 0);
  assert.match(c.status(), /no emails/i);
});

// ── Websites ─────────────────────────────────────────────────────────────────
function domains({ loaded = true, list = ['a.com', 'b.com'], answer } = {}) {
  const p = fakePage(), posts = [];
  const page = {
    document: p.document, API_BASE: 'API', escapeHtml: String, isLoaded: () => loaded, loadChatbotStatus() {}, showUpgradeModal: () => posts.push('upgrade'),
    installationData: { clientId: 'acme', allowedDomains: list, maxDomains: 3, plan: 'starter' },
    apiFetch: async (url, opts = {}) => {
      if (opts.method === 'POST') { const sent = JSON.parse(opts.body).allowedDomains; posts.push(sent); return answer ? answer(sent) : reply(200, { allowedDomains: sent }); }
      throw new TypeError('Failed to fetch');
    },
  };
  const out = makeDomainList(page);
  out.wireDomainList();
  const add = (d) => { p.byId('dash-new-domain').value = d; return p.byId('dash-add-domain-btn').listeners.click(); };
  const remove = (name) => out.removeDomain(name);
  const undoButton = () => p.byId('dash-domains-status').children.at(-1);
  return { ...p, page, posts, out, add, remove, get undo() { return undoButton() ? () => undoButton().listeners.click() : null; }, status: () => p.byId('dash-domains-status').textContent };
}

test('websites: one is added to the saved list', async () => {
  const d = domains();
  await d.add('https://www.c.com/page');
  assert.deepEqual(d.posts, [['a.com', 'b.com', 'www.c.com']]);
  assert.deepEqual(d.page.installationData.allowedDomains, ['a.com', 'b.com', 'www.c.com']);
  assert.equal(d.byId('dash-new-domain').value, '');
});

test('websites: a removed one can be put back where it was', async () => {
  const d = domains({ list: ['a.com', 'b.com', 'c.com'] });
  await d.remove('b.com');
  assert.deepEqual(d.page.installationData.allowedDomains, ['a.com', 'c.com']);
  await d.undo();
  assert.deepEqual(d.posts, [['a.com', 'c.com'], ['a.com', 'b.com', 'c.com']]);
  assert.match(d.status(), /b\.com is back/);
});

test('websites: removing the last one says the chatbot is off everywhere, and can be undone', async () => {
  const d = domains({ list: ['a.com'] });
  await d.remove('a.com');
  assert.match(d.status(), /no longer answers on any website/);
  assert.match(d.byId('dash-domain-list').innerHTML, /Add your website to go live/);
  await d.undo();
  assert.deepEqual(d.page.installationData.allowedDomains, ['a.com']);
});

test('websites: a removal that failed offers no Undo', async () => {
  const d = domains({ answer: () => reply(500, { error: 'Failed' }) });
  await d.remove('a.com');
  assert.equal(d.undo, null);
});

// A bot with no saved website answers nowhere (chatbot-api, siteGate), and nothing is added by itself. The
// page used to say the opposite. The Bytes website's own bot answers on web.bytesfx.com whatever its list says.
test('websites: no text says that an empty list allows every site, or that one is added by itself', () => {
  for (const f of ['index.html', 'main.js', 'domain-list.js']) {
    assert.doesNotMatch(dash(f), /empty to allow any|empty allows any|saved (here )?automatically/i, f);
  }
  const gate = readFileSync(new URL('../../chatbot-api/src/index.ts', import.meta.url), 'utf8');
  assert.match(gate, /HOUSE_DOMAINS = \['web\.bytesfx\.com'\]/);
  assert.doesNotMatch(dash('index.html'), /site-domains/, 'so its settings have no list to fill in');
  assert.doesNotMatch(dash('site-form.js'), /allowedDomains/, 'and a save leaves the stored one as it is');
});

test('websites: nothing is sent when the saved list did not load', async () => {
  const d = domains({ loaded: false, list: [] });
  d.out.renderDomainList([], 1);
  assert.match(d.byId('dash-domain-list').innerHTML, /have not loaded/);
  assert.equal(d.byId('dash-add-domain-btn').disabled, true);
  assert.equal(d.byId('dash-domain-count').textContent, '–');
  await d.add('c.com');
  assert.deepEqual(d.posts, []);
});

test('websites: one the server refused is not in the next save', async () => {
  let refuse = true;
  const d = domains({ answer: (sent) => (refuse ? reply(400, { error: 'We could not find typo.con.' }) : reply(200, { allowedDomains: sent })) });
  await d.add('typo.con'); // the list cannot be read again either: this server answers no GET
  assert.match(d.status(), /^We could not find typo\.con\./);
  assert.deepEqual(d.page.installationData.allowedDomains, ['a.com', 'b.com']);
  assert.equal(d.byId('dash-new-domain').value, 'typo.con', 'what was typed is still there to correct');
  refuse = false;
  await d.add('c.com');
  assert.deepEqual(d.posts.at(-1), ['a.com', 'b.com', 'c.com']);
});

test('websites: a second change waits for the first, or it would undo it', async () => {
  let release;
  const d = domains({ list: ['a.com'], answer: (sent) => new Promise(r => { release = () => r(reply(200, { allowedDomains: sent })); }) });
  const first = d.add('b.com');
  await d.add('c.com');
  assert.equal(d.posts.length, 1);
  release(); await first;
  assert.deepEqual(d.page.installationData.allowedDomains, ['a.com', 'b.com']);
});

// ── Proposal edits ───────────────────────────────────────────────────────────
test('proposal: an edit is kept for its own lead until it is saved or undone', () => {
  const e = makeProposalEdits();
  assert.equal(e.get(1, 'Draft'), null);
  e.note(1, 'Draft, edited', 'Draft');
  assert.deepEqual(e.get('1', 'Draft'), { text: 'Draft, edited', changed: false });
  assert.equal(e.get(2, 'Draft'), null, 'another lead has none');
  assert.ok(e.any());
  e.note(1, 'Draft', 'Draft');
  assert.equal(e.any(), false, 'typed back to the saved draft: nothing to keep');
  e.note(1, 'Edited', 'Draft'); e.forget(1);
  assert.equal(e.get(1, 'Draft'), null);
});

test('proposal: an edit the server already has is not unsaved', () => {
  const e = makeProposalEdits();
  e.note(1, 'Mine ', 'Draft'); // a send that failed: the server kept the text, without the space
  assert.equal(e.get(1, 'Mine'), null);
  assert.equal(e.any(), false);
});

test('proposal: it says when the saved draft changed after the edit', () => {
  const e = makeProposalEdits();
  e.note(1, 'Mine', 'Draft one');
  assert.equal(e.get(1, 'Draft two').changed, true);
  e.note(1, 'Mine, more', 'Draft two');
  assert.equal(e.get(1, 'Draft two').changed, true, 'typing on does not hide it');
  assert.equal(makeProposalEdits().get(1, 'x'), null);
  e.note(3, 'Line\nmore', 'Line'); e.note(3, 'Line\n', 'Line\r\n');
  assert.equal(e.get(3, 'Line'), null, 'line ends alone are not an edit');
});

// main.js is a plain script, so its wiring is read as text
test('proposal: AI is named only where the plan has it', () => {
  const free = proposalWords(true), paid = proposalWords(false);
  assert.match(paid.redraft, /AI/); assert.match(paid.replace, /AI draft/); assert.match(paid.hint, /^Writes one from/);
  assert.equal(free.redraft, 'Start again from the template'); assert.doesNotMatch(free.redraft + free.replace, /AI/);
  assert.match(free.hint, /template.*AI writes them on a paid plan/); assert.match(free.replace, /template\? Your edits will be lost/);
  // An admin sees leads of clients on any plan, so nothing is said of how it will be written
  const admin = proposalWords(false, true); assert.equal(admin.redraft, 'Draft it again'); assert.doesNotMatch(Object.values(admin).join(), /AI|template/);
  assert.doesNotMatch(Object.values(free).concat(Object.values(paid)).join(), /[—–]/);
  const src = dash('main.js'); assert.equal(src.split("proposalWords(isFreeLocked(), userRole === 'admin')").length, 3); assert.doesNotMatch(src, /Redraft with AI/);
});

test('proposal: a save, a send and a redraft all let go of the edit before the leads are drawn again', () => {
  const src = dash('main.js'), start = src.indexOf('function ldWireProposal(');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  const posted = body.indexOf('await ldPost('), forgot = body.indexOf('proposalEdits.forget(l.id);', posted);
  assert.ok(posted > 0 && forgot > posted && forgot < body.indexOf('await loadLeads()'));
});

test('the page gives the forms the functions that clear "Unsaved changes", not the ones they replace', () => {
  for (const name of ['populateCampaignSettings', 'populateChatbotSettings', 'populateMailSettings']) assert.ok(dash('main.js').includes(`${name}: (d) => ${name}(d)`), name);
});
