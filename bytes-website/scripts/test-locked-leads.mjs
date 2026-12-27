// The note on the Leads page about leads over the plan's limits (locked-leads.js), against a fake page and a fake server,
// and its wiring in index.html / main.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emailStatus, lockedText, makeLockedNote } from '../public/dashboard/locked-leads.js';

const here = dirname(fileURLToPath(import.meta.url));
const dash = (f) => readFileSync(join(here, '..', 'public', 'dashboard', f), 'utf8');
const FREE = { count: 3, perDay: 10, contacts: 50, keptDays: 90 };

function page({ admin = false, answers = [FREE] } = {}) {
  const el = { hidden: true, innerHTML: '', listeners: {}, addEventListener(t, f) { this.listeners[t] = f; } }, calls = [], went = [];
  const apiFetch = async (url) => { calls.push(url); let a = answers[Math.min(calls.length, answers.length) - 1]; if (typeof a === 'function') a = await a(); if (a instanceof Error) throw a; return { ok: !a.status, status: a.status || 200, json: async () => a }; };
  const note = makeLockedNote({ document: { getElementById: (id) => { assert.equal(id, 'ld-locked'); return el; } }, apiFetch, API_BASE: 'API', isAdmin: () => admin, seePlans: () => went.push('plans'), showLogs: () => went.push('logs') });
  return { el, calls, went, note, click: (what) => el.listeners.click({ target: { closest: (s) => (s === `[data-locked-${what}]` ? {} : null) } }) };
}

test('the text says how many, why, when they open, when they go, and where the chats are', () => {
  const t = lockedText(FREE);
  assert.match(t, /^3 leads are locked\./);
  assert.match(t, /10 new leads a day and 50 in total/);
  assert.match(t, /paid plan/); assert.match(t, /90 days/); assert.match(t, /Chat Logs/);
  assert.match(lockedText({ ...FREE, count: 1 }), /^1 lead is locked\..* it .*It opens/s);
  assert.match(lockedText({ ...FREE, count: 1200 }), /^1,200 leads are locked\./);
  assert.doesNotMatch(t, /—|–/); // no long dashes in customer text
});

test('it shows when leads are locked, and goes when they are open', async () => {
  const t = page({ answers: [FREE, { count: 0 }] });
  await t.note.load();
  assert.deepEqual(t.calls, ['API/api/leads/locked']);
  assert.equal(t.el.hidden, false); assert.match(t.el.innerHTML, /3 leads are locked/);
  await t.note.load(); assert.equal(t.el.hidden, true);
});

test('a failed look changes nothing, and an older answer never replaces a newer one', async () => {
  const t = page({ answers: [FREE, new Error('offline'), { status: 500 }] });
  await t.note.load(); await t.note.load(); await t.note.load();
  assert.equal(t.el.hidden, false); assert.match(t.el.innerHTML, /3 leads/);
  let slow; const u = page({ answers: [() => new Promise(r => { slow = () => r(FREE); }), { count: 0 }] });
  const first = u.note.load(); await u.note.load(); slow(); await first;
  assert.equal(u.el.hidden, true);
});

test('looking again with the same answer leaves the note as it is', async () => {
  const t = page({ answers: [FREE, FREE, { ...FREE, count: 4 }] });
  await t.note.load(); t.el.innerHTML = 'in use'; await t.note.load(); assert.equal(t.el.innerHTML, 'in use');
  await t.note.load(); assert.match(t.el.innerHTML, /4 leads/);
});

test('its buttons lead to the plans and to the chats; admins are not asked about', async () => {
  const t = page(); await t.note.load(); t.click('plans'); t.click('logs'); t.click('nothing');
  assert.deepEqual(t.went, ['plans', 'logs']);
  const a = page({ admin: true }); await a.note.load();
  assert.equal(a.calls.length, 0); assert.equal(a.el.hidden, true);
});

test('the email status of a lead: asked to confirm, or not asked yet', () => {
  const l = { id: 4, email: 'ann@clinic.org', is_verified: 0, verification_token: null };
  assert.equal(emailStatus({ ...l, is_verified: 1 }), '✓ Verified');
  assert.match(emailStatus({ ...l, verification_token: 't' }), /haven't clicked the link/); assert.doesNotMatch(emailStatus({ ...l, verification_token: 't' }), /button/);
  assert.match(emailStatus(l), /haven't been asked to confirm it\. <button type="button" class="cl-btn" data-d-confirm>Send confirmation email<\/button>/);
  for (const no of [{ email: '' }, { outcome: 'won' }, { unsubscribed: 1 }]) assert.doesNotMatch(emailStatus({ ...l, ...no }), /button/);
  const main = dash('main.js'); assert.match(main, /row\('Email status', emailStatus\(l\)\)/); assert.match(main, /\[data-d-confirm\][\s\S]{0,250}\/confirm-email/);
});

test('the page has it, and looks only after the leads have loaded', () => {
  assert.match(dash('index.html'), /<div id="ld-locked" class="fp-note" role="status" hidden><\/div>/);
  assert.match(dash('modules.js'), /from '\.\/locked-leads\.js'/);
  // The leads request is what opens locked leads after an upgrade, so the count comes after its answer
  const main = dash('main.js'), from = main.indexOf('async function fetchLeads()'), body = main.slice(from, main.indexOf('\n}', from));
  assert.ok(body.indexOf('lockedNote.load()') > body.indexOf('await res.json();\n'.trim()) && body.indexOf('lockedNote.load()') > 0);
  assert.match(main, /kept locked/); // the Free plan's banner
});
