// Deleting a lead from the dashboard, and "Find a person" on Chat Logs. These tests drive find-person.js against a fake
// page and a fake server, and read index.html / main.js for the wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFindPerson, deleteQuestion, deletedText } from '../public/dashboard/find-person.js';

const here = dirname(fileURLToPath(import.meta.url));
const dash = (f) => readFileSync(join(here, '..', 'public', 'dashboard', f), 'utf8');
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const FOUND = { more: false, leads: [{ id: 7, name: 'Ann <Lee>', email: 'ann@clinic.org', service: 'Implants', summary: 'Wants implants', timestamp: 1798192800000, own: true, hasChat: true }, { id: 9, name: 'Sam', email: 'sam@farm.org', service: '', summary: '', timestamp: 1798192800000, own: false, hasChat: false }],
  chats: [{ id: 'aaaa-1', start: 1798192800000, end: 1798192860000, leadId: 7, messages: [{ t: 1798192800000, user: 'I am <b>Ann</b>, ann@clinic.org', bot: 'Thanks' }] }, { id: 'row:4', start: 5, end: 5, leadId: null, messages: [{ t: 5, user: 'ann@clinic.org', bot: '' }] }] };

function page({ admin = false, reply = () => FOUND, yes = true } = {}) {
  const els = new Map(), calls = [], asked = [], opened = [], changed = [], shown = [];
  const byId = (id) => { if (!els.has(id)) els.set(id, { id, innerHTML: '', textContent: '', value: '', hidden: true, disabled: false, listeners: {}, focus() { this.focused = true; }, scrollIntoView() {}, addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }, async fire(t, e = {}) { for (const f of this.listeners[t] || []) await f({ preventDefault() {}, ...e }); } }); return els.get(id); };
  const apiFetch = async (url, o = {}) => { const call = { url: url.replace('API', ''), method: o.method || 'GET', body: o.body && JSON.parse(o.body) }; calls.push(call); const r = await reply(call, calls.length); if (r instanceof Error) throw r; return { ok: !r.status || r.status < 400, status: r.status || 200, json: async () => r }; };
  const fp = makeFindPerson({ document: { getElementById: byId }, apiFetch, API_BASE: 'API', escapeHtml, isAdmin: () => admin, clients: () => ['acme', 'default'], confirm: (q) => { asked.push(q); return yes; }, openLead: (id) => opened.push(id), onLeadGone: (id) => changed.push('lead ' + id), onChatGone: () => changed.push('chat'), showLogs: () => shown.push(1) });
  const click = (data) => byId('fp-results').fire('click', { target: { closest: () => ({ dataset: data, disabled: false }) } });
  return { fp, byId, calls, asked, opened, changed, shown, click };
}

test('the question names what goes: the chat only when the lead has one', () => {
  assert.equal(deleteQuestion({ name: 'Ann Lee', session_id: 'x' }), "Delete Ann Lee, their emails, files and chat? This can't be undone.");
  assert.equal(deleteQuestion({ name: 'Ann Lee' }), "Delete Ann Lee, their emails and files? This can't be undone.");
  assert.equal(deleteQuestion({ name: 'Visitor', email: 'a@b.org', hasChat: true }), "Delete a@b.org, their emails, files and chat? This can't be undone.");
  assert.match(deleteQuestion({}), /^Delete this lead, their emails/);
  // Two people can have the same name: the address tells them apart
  assert.equal(deleteQuestion({ name: ' Ann Lee ', email: 'ann@x.org', hasChat: true }), "Delete Ann Lee (ann@x.org), their emails, files and chat? This can't be undone.");
  assert.notEqual(deleteQuestion({ name: 'Ann Lee', email: 'ann@x.org' }), deleteQuestion({ name: 'Ann Lee', email: 'a.lee@y.org' }));
  assert.equal(deleteQuestion({ name: 'Visitor', email: 'a@b.org' }), "Delete a@b.org, their emails and files? This can't be undone.");
});

test('the result says only what the server says went', () => {
  const l = { name: 'Ann Lee', email: 'ann@clinic.org' };
  assert.equal(deletedText({ chat: 'deleted', otherLeads: 0, otherChats: 0 }, l), 'Ann Lee was deleted, with their emails, files and chat. No other lead or chat holds ann@clinic.org.');
  assert.equal(deletedText({ chat: 'none', otherLeads: 1, otherChats: 0 }, l), 'Ann Lee was deleted, with their emails and files. 1 lead still holds ann@clinic.org.');
  assert.equal(deletedText({ chat: 'deleted', otherLeads: 2, otherChats: 1 }, l), 'Ann Lee was deleted, with their emails, files and chat. 2 leads and 1 chat still hold ann@clinic.org.');
  assert.match(deletedText({ chat: 'kept', why: 'other-address', otherLeads: 0, otherChats: 1 }, l), /with their emails and files\. Their chat was kept, because it seems to hold another email address, which may be somebody else's\. 1 chat still holds/);
  assert.match(deletedText({ chat: 'deleted', otherLeads: 0, otherChats: 0, near: 2 }, l), /No other lead or chat holds ann@clinic\.org, but 2 hold something close to it\.$/);
  assert.match(deletedText({ chat: 'deleted', otherLeads: 0, otherChats: 0, near: 0 }, l, true), /No other lead or chat of this client holds ann@clinic\.org\.$/);
  assert.match(deletedText({ chat: 'deleted', otherLeads: 0, otherChats: 1, near: 1 }, l, true), /\. 1 chat of this client still holds ann@clinic\.org\. 1 more holds something close to it\.$/);
  assert.match(deletedText({ chat: 'deleted', otherLeads: null, otherChats: null }, l), /We couldn't check whether other leads or chats hold ann@clinic\.org\.$/);
  assert.equal(deletedText({ success: true }, l), 'Ann Lee was deleted.'); // a server that says nothing about the chat
  for (const a of [{ chat: 'deleted', otherLeads: 0, otherChats: 0 }, {}]) assert.doesNotMatch(deletedText(a, l), /everything|all /i);
});

test('deleting a lead asks first, asks for the chat too, and leaves a note that leads to the rest', async () => {
  const t = page({ reply: (c) => (c.method === 'DELETE' ? { success: true, chat: 'deleted', otherLeads: 0, otherChats: 2 } : FOUND) });
  t.fp.wire();
  assert.equal(await t.fp.deleteLead({ id: 7, name: 'Ann', email: 'ann@clinic.org', client_id: 'acme', session_id: 's' }), true);
  assert.deepEqual([t.calls[0].method, t.calls[0].url], ['DELETE', '/api/leads/7?chat=1']);
  assert.deepEqual(t.changed, ['lead 7']);
  assert.equal(t.byId('ld-deleted').hidden, false);
  assert.match(text(t.byId('ld-deleted').innerHTML), /2 chats still hold ann@clinic\.org\. Find them/);
  await t.byId('ld-deleted').fire('click', { target: { closest: (s) => (s === '[data-fp-find]' ? {} : null) } });
  assert.equal(t.shown.length, 1);
  assert.deepEqual(t.calls[1], { url: '/api/people/find', method: 'POST', body: { email: 'ann@clinic.org' } });
  const no = page({ yes: false }); assert.equal(await no.fp.deleteLead({ id: 7 }), false); assert.equal(no.calls.length, 0);
  const bad = page({ reply: () => ({ status: 500, error: 'Failed to delete lead' }) }); await assert.rejects(bad.fp.deleteLead({ id: 7 }), /Failed to delete lead/); assert.deepEqual(bad.changed, []);
});

test('only close matches left: the note still leads to them', async () => {
  const t = page({ admin: true, reply: () => ({ success: true, chat: 'deleted', otherLeads: 0, otherChats: 0, near: 1 }) });
  await t.fp.deleteLead({ id: 7, name: 'Ann', email: 'ann@clinic.org', client_id: 'acme' });
  assert.match(t.byId('ld-deleted').innerHTML, /data-fp-find/); assert.match(text(t.byId('ld-deleted').innerHTML), /No other lead or chat of this client holds/);
});

test('a chat that made a lead under another address: the page shows it, and says that it stays', async () => {
  const jo = { id: 5, name: 'Jo', email: 'jo@bell.co.uj', timestamp: 5, own: false, byChat: true, hasChat: true }, chat = { ...FOUND.chats[0], leadId: 5 };
  let gone = false; const t = page({ reply: (c) => (c.method === 'DELETE' ? (gone = true, { success: true }) : gone ? { leads: [], chats: [], more: false } : { leads: [jo], chats: [chat], more: false }) });
  t.fp.wire(); await t.fp.open('jo@bell.co.uk'); assert.match(text(t.byId('fp-results').innerHTML), /Jo Made by a chat below/);
  await t.click({ fpChat: 'aaaa-1' }); assert.match(t.asked[0], /^Delete this chat of 1 message\? The lead it made, Jo \(jo@bell\.co\.uj\), stays\. This can't be undone\.$/);
  assert.match(t.byId('fp-status').textContent, /^The chat was deleted\. The lead it made, Jo \(jo@bell\.co\.uj\), is still there\. No lead or chat holds jo@bell\.co\.uk\.$/);
});

test('close matches are marked, and never called the person', async () => {
  const near = { more: false, leads: [{ ...FOUND.leads[1], email: 'joann@clinic.org', near: true }], chats: [{ ...FOUND.chats[1], near: true }] };
  const t = page({ reply: () => near }); t.fp.wire(); await t.fp.open('ann@clinic.org');
  assert.equal(text(t.byId('fp-results').innerHTML).split('Close to the address').length, 3); assert.doesNotMatch(t.byId('fp-results').innerHTML, /Mentions the address/);
  assert.match(t.byId('fp-status').textContent, /^No lead or chat holds exactly ann@clinic\.org\. These hold something close to it, so they may be somebody else's\./);
  const both = page({ admin: true, reply: () => ({ ...near, leads: FOUND.leads }) }); both.fp.wire(); both.fp.open('', 'acme'); both.byId('fp-email').value = 'ann@clinic.org'; await both.byId('fp-form').fire('submit'); assert.match(both.byId('fp-status').textContent, /^Read each one before you delete it\./);
  const none = page({ admin: true, reply: () => ({ leads: [], chats: [], more: false }) }); none.fp.wire(); await none.fp.open('x@y.org', 'acme'); assert.match(none.byId('fp-status').textContent, /No lead or chat of this client holds x@y\.org/);
});

test('nothing left to find: no button that leads nowhere', async () => {
  const t = page({ reply: () => ({ success: true, chat: 'deleted', otherLeads: 0, otherChats: 0 }) });
  await t.fp.deleteLead({ id: 7, name: 'Ann', email: 'ann@clinic.org' });
  assert.doesNotMatch(t.byId('ld-deleted').innerHTML, /data-fp-find/);
});

test('a search: the address in the body, and every lead and chat to read, safely', async () => {
  const t = page(); t.byId('fp-email').value = ' ann@clinic.org ';
  t.fp.wire(); await t.byId('fp-form').fire('submit');
  assert.deepEqual(t.calls, [{ url: '/api/people/find', method: 'POST', body: { email: 'ann@clinic.org' } }]);
  const html = t.byId('fp-results').innerHTML, words = text(html);
  assert.match(words, /2 leads/); assert.match(words, /2 chats/); assert.match(words, /Ann <Lee>/); assert.match(words, /Mentions the address/); assert.match(words, /I am <b>Ann<\/b>/);
  assert.doesNotMatch(html, /<b>Ann|Ann <Lee>/);
  for (const d of ['data-fp-lead="7"', 'data-fp-open="7"', 'data-fp-chat="aaaa-1"', 'data-fp-chat="row:4"']) assert.ok(html.includes(d), d);
});

test('an admin names the client, and that client is asked for each time', async () => {
  const t = page({ admin: true }); t.fp.wire(); t.fp.open('ann@clinic.org', ''); await t.byId('fp-form').fire('submit');
  assert.equal(t.calls.length, 0); assert.match(t.byId('fp-status').textContent, /Choose a client/); assert.match(t.byId('fp-client').innerHTML, /Bytes website/);
  t.byId('fp-client').value = 'acme'; await t.byId('fp-form').fire('submit'); assert.equal(t.calls[0].body.clientId, 'acme');
  t.byId('fp-client').value = 'default'; await t.click({ fpChat: 'aaaa-1' }); // the result on the page is still acme's
  assert.equal(t.calls[1].url, '/api/chats/aaaa-1?messages=1&clientId=acme');
});

test('deleting a chosen chat asks first, then searches again', async () => {
  const t = page({ reply: (c) => (c.method === 'DELETE' ? { success: true } : FOUND) }); t.fp.wire(); await t.fp.open('ann@clinic.org');
  await t.click({ fpChat: 'row:4' });
  assert.match(t.asked[0], /^Delete this chat of 1 message/); assert.equal(t.calls[1].url, '/api/chats/row%3A4?messages=1'); assert.equal(t.calls[1].method, 'DELETE'); assert.equal(t.calls.length, 3); assert.deepEqual(t.changed, ['chat']);
  await t.click({ fpLead: '7' }); assert.equal(t.calls[3].url, '/api/leads/7?chat=1'); assert.equal(t.calls.length, 5); assert.match(t.asked[1], /files and chat\?/);
  await t.click({ fpOpen: '9' }); assert.deepEqual(t.opened, [9]);
});

test('a failure says so and never looks like "nothing found"', async () => {
  const t = page({ reply: () => new Error('offline') }); t.fp.wire(); await t.fp.open('ann@clinic.org');
  assert.match(t.byId('fp-status').textContent, /Could not search: offline/); assert.equal(t.byId('fp-results').innerHTML, '');
  const none = page({ reply: () => ({ leads: [], chats: [], more: false }) }); none.fp.wire(); await none.fp.open('x@y.org'); assert.match(none.byId('fp-status').textContent, /No lead or chat holds x@y\.org/);
  const many = page({ reply: () => ({ ...FOUND, more: true }) }); many.fp.wire(); await many.fp.open('ann@clinic.org'); assert.match(many.byId('fp-status').textContent, /There are more/);
});

test('a chat that has grown since it was read: it says so, and shows it as it is now', async () => {
  const t = page({ reply: (c) => (c.method === 'DELETE' ? { status: 409, error: 'This chat has new messages. Read them first.' } : FOUND) }); t.fp.wire(); await t.fp.open('ann@clinic.org');
  await t.click({ fpChat: 'aaaa-1' }); assert.match(t.byId('fp-status').textContent, /^This chat has new messages\. Read them first\./); assert.equal(t.calls.length, 3); assert.deepEqual(t.changed, []);
});

test('an answer that comes after a newer search is dropped', async () => {
  let first; const t = page({ reply: (c, n) => (n === 1 ? new Promise((r) => { first = () => r(FOUND); }) : { leads: [], chats: [], more: false }) });
  t.fp.wire(); const a = t.fp.open('ann@clinic.org'); await t.fp.open('x@y.org'); first(); await a;
  assert.match(t.byId('fp-status').textContent, /x@y\.org/); assert.equal(t.byId('fp-results').innerHTML, '');
});

test('wiring: the panel, the button, the note and the module', () => {
  const html = dash('index.html'), main = dash('main.js');
  for (const id of ['fp-open', 'fp-panel', 'fp-form', 'fp-email', 'fp-client', 'fp-status', 'fp-results', 'fp-close', 'ld-deleted']) assert.equal(html.split(`id="${id}"`).length, 2, id);
  const logs = html.slice(html.indexOf('id="logs-view"'), html.indexOf('id="clients-view"')); assert.ok(logs.includes('id="fp-panel"'));
  assert.match(html.slice(html.indexOf('id="leads-view"'), html.indexOf('id="logs-view"')), /id="ld-deleted"/);
  assert.match(main, /makeFindPerson\(/); assert.match(main, /findPerson\.wire\(\)/); assert.match(main, /findPerson\.deleteLead\(l\)/);
  assert.doesNotMatch(main, /their email sequence\? This can't be undone/);
  assert.match(dash('modules.js'), /makeFindPerson/);
});

test('a locked lead: marked, not opened, and deleted under its own number', async () => {
  const L = { id: 'locked-7', locked: true, name: '', email: 'ann@clinic.org', service: '', summary: '', timestamp: 1798192800000, own: true, hasChat: true };
  const t = page({ reply: (c) => (c.method === 'DELETE' ? { success: true, chat: 'deleted', otherLeads: 0, otherChats: 0 } : { more: false, leads: [L, { ...FOUND.leads[0] }], chats: [{ ...FOUND.chats[0], leadId: 'locked-7' }] }) });
  t.fp.wire(); await t.fp.open('ann@clinic.org');
  const html = t.byId('fp-results').innerHTML;
  assert.match(text(html), /Locked lead Over your plan's limit/);
  assert.doesNotMatch(html, /data-fp-open="locked-7"/); assert.match(html, /data-fp-open="7"/);
  assert.match(text(html), /made the lead ann@clinic\.org/);
  await t.click({ fpLead: 'locked-7' });
  assert.equal(t.asked[0], "Delete the locked lead of ann@clinic.org and its chat? This can't be undone.");
  const del = t.calls.find(c => c.method === 'DELETE'); assert.equal(del.url, '/api/leads/locked-7?chat=1');
  assert.equal(deletedText({ chat: 'deleted', otherLeads: 0, otherChats: 0 }, L), 'ann@clinic.org was deleted, with their chat. No other lead or chat holds ann@clinic.org.');
  assert.match(deletedText({ chat: 'kept', otherLeads: 0, otherChats: 1 }, L), /^ann@clinic\.org was deleted\. Their chat was kept\./);
  assert.equal(deleteQuestion({ ...L, name: 'Ann Lee', hasChat: false }), "Delete the locked lead of Ann Lee (ann@clinic.org)? This can't be undone.");
});
