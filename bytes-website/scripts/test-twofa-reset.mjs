// Account settings PR 2: an admin asks, from Manage Clients, to reset a client's 2FA; the client approves or
// declines from the emailed link. These tests drive twofa-reset.js against a fake page and a fake server, and
// read index.html / main.js for the wiring.
//
// The rules they hold the page to: opening the link changes nothing (it only asks what the link is: mail
// scanners open links), and each decision is one press.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeResetRequest, makeResetDecision } from '../public/dashboard/twofa-reset.js';

const here = dirname(fileURLToPath(import.meta.url));
const dash = (f) => readFileSync(join(here, '..', 'public', 'dashboard', f), 'utf8');
const TOKEN = '00000000-0000-4000-8000-000000000000';

function element() {
  const el = {
    hidden: false, disabled: false, textContent: '', value: '', style: {}, listeners: {}, focused: 0,
    addEventListener(type, f) { (this.listeners[type] ||= []).push(f); },
    focus() { this.focused++; },
    async click() { for (const f of this.listeners.click || []) await f({ preventDefault() {} }); },
  };
  return el;
}
const answer = (status, json) => () => ({ ok: status < 400, status, json: async () => json });
function page(replies = {}) {
  const els = new Map();
  const byId = (id) => { if (!els.has(id)) els.set(id, element()); return els.get(id); };
  const calls = [];
  const send = async (url, opts = {}) => {
    calls.push({ url: url.replace('API', ''), body: opts.body ? JSON.parse(opts.body) : null });
    const r = replies[url.replace('API', '')];
    if (!r) return answer(200, {})();
    if (r instanceof Error) throw r;
    return r();
  };
  const replaced = [];
  const p = {
    document: { getElementById: byId }, apiFetch: send, fetch: send, API_BASE: 'API',
    history: { replaceState: (a, b, u) => replaced.push(u) }, location: { pathname: '/dashboard/' },
  };
  return { p, byId, calls, replaced };
}

// ── The client's page ──
test('opening the link only asks what it is (nothing is decided), and takes the token out of the address bar', async () => {
  const t = page({ '/api/2fa-reset/check': answer(200, { status: 'pending', requestedAt: Date.UTC(2026, 11, 9, 10), companyName: 'Shop Co' }) });
  await makeResetDecision(t.p).open(TOKEN);
  assert.deepEqual(t.calls.map(c => c.url), ['/api/2fa-reset/check']);
  assert.deepEqual(t.calls[0].body, { token: TOKEN });
  assert.deepEqual(t.replaced, ['/dashboard/']);
  assert.equal(t.byId('social-login-section').style.display, 'none');
  assert.equal(t.byId('twofa-reset-section').style.display, 'block');
  assert.match(t.byId('twofa-reset-text').textContent, /BytesFX asked on .+ to reset two-factor authentication for Shop Co\./);
  assert.equal(t.byId('twofa-reset-approve').hidden, false);
  assert.equal(t.byId('twofa-reset-decline').hidden, false);
});

test('Approve sends one decision and says what happens next; both buttons go', async () => {
  const t = page({
    '/api/2fa-reset/check': answer(200, { status: 'pending', requestedAt: 1, companyName: 'Shop Co' }),
    '/api/2fa-reset/decide': answer(200, { success: true, status: 'approved' }),
  });
  await makeResetDecision(t.p).open(TOKEN);
  await t.byId('twofa-reset-approve').click();
  assert.deepEqual(t.calls.at(-1), { url: '/api/2fa-reset/decide', body: { token: TOKEN, decision: 'approve' } });
  assert.equal(t.byId('twofa-reset-result').textContent, 'Done. You can now sign in without a code. Turn two-factor auth on again from Account settings.');
  assert.equal(t.byId('twofa-reset-approve').hidden, true);
  assert.equal(t.byId('twofa-reset-decline').hidden, true);
  await t.byId('twofa-reset-approve').click();
  assert.equal(t.calls.filter(c => c.url === '/api/2fa-reset/decide').length, 1, 'one press, one decision');
});

test('"I didn\'t ask for this" declines, and the page says 2FA is still on', async () => {
  const t = page({
    '/api/2fa-reset/check': answer(200, { status: 'pending', requestedAt: 1, companyName: '' }),
    '/api/2fa-reset/decide': answer(200, { success: true, status: 'declined' }),
  });
  await makeResetDecision(t.p).open(TOKEN);
  await t.byId('twofa-reset-decline').click();
  assert.deepEqual(t.calls.at(-1).body, { token: TOKEN, decision: 'decline' });
  assert.equal(t.byId('twofa-reset-result').textContent, "Nothing was changed: your two-factor authentication is still on. Since you didn't ask for this, consider changing your Google or LinkedIn password.");
});

test('an expired or used link says so, with no buttons', async () => {
  let t = page({ '/api/2fa-reset/check': answer(404, { error: 'This link has expired or was already used.' }) });
  await makeResetDecision(t.p).open(TOKEN);
  assert.equal(t.byId('twofa-reset-result').textContent, 'This link has expired or was already used.');
  assert.equal(t.byId('twofa-reset-approve').hidden, true);
  t = page({
    '/api/2fa-reset/check': answer(200, { status: 'pending', requestedAt: 1, companyName: 'X' }),
    '/api/2fa-reset/decide': answer(404, { error: 'This link has expired or was already used.' }),
  });
  await makeResetDecision(t.p).open(TOKEN);
  await t.byId('twofa-reset-approve').click();
  assert.equal(t.byId('twofa-reset-result').textContent, 'This link has expired or was already used.');
});

test('no connection: the buttons stay, to try again', async () => {
  const t = page({ '/api/2fa-reset/check': answer(200, { status: 'pending', requestedAt: 1, companyName: 'X' }), '/api/2fa-reset/decide': new TypeError('Failed to fetch') });
  await makeResetDecision(t.p).open(TOKEN);
  await t.byId('twofa-reset-approve').click();
  assert.match(t.byId('twofa-reset-result').textContent, /Could not reach our servers/);
  assert.equal(t.byId('twofa-reset-approve').hidden, false);
  assert.equal(t.byId('twofa-reset-approve').disabled, false);
});

test('a link opened with no connection still offers the decision (the token has left the address bar)', async () => {
  const t = page({ '/api/2fa-reset/check': new TypeError('Failed to fetch') });
  await makeResetDecision(t.p).open(TOKEN);
  assert.match(t.byId('twofa-reset-result').textContent, /Could not reach our servers/);
  assert.equal(t.byId('twofa-reset-approve').hidden, false);
  assert.deepEqual(t.replaced, ['/dashboard/']);
});

// ── The admin's drawer ──
const client = (x) => ({ clientId: 'c_shop', twoFactorOn: true, reset: null, ...x });
test('the drawer shows 2FA and the newest reset request, and offers Reset only when 2FA is on', () => {
  const cases = [
    [client({ twoFactorOn: false }), 'Off', true],
    [client(), 'On', false],
    [client({ reset: { status: 'pending', at: 1 } }), 'On · Reset requested, waiting for the client', false],
    [client({ twoFactorOn: false, reset: { status: 'approved', at: 1 } }), 'Off · Reset approved by the client', true],
    [client({ reset: { status: 'declined', at: 1 } }), 'On · Reset declined by the client', false],
    [client({ reset: { status: 'expired', at: 1 } }), 'On · Reset request expired', false],
  ];
  for (const [c, text, noButton] of cases) {
    const t = page();
    makeResetRequest(t.p).show(c);
    assert.equal(t.byId('mc-2fa').hidden, false);
    assert.equal(t.byId('mc-2fa-state').textContent, text);
    assert.equal(t.byId('mc-2fa-reset').hidden, noButton, text);
    assert.equal(t.byId('mc-2fa-form').hidden, true);
  }
  const t = page();
  makeResetRequest(t.p).show(null);
  assert.equal(t.byId('mc-2fa').hidden, true, 'a new client being added has no 2FA block');
});

test('Reset 2FA asks for the admin\'s own code, sends the request, and shows it waiting', async () => {
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': answer(200, { success: true, status: 'pending', owners: 1 }) });
  const r = makeResetRequest(t.p);
  r.show(client());
  await t.byId('mc-2fa-reset').click();
  assert.equal(t.byId('mc-2fa-form').hidden, false);
  assert.ok(t.byId('mc-2fa-code').focused > 0);
  t.byId('mc-2fa-code').value = ' 123456 ';
  await t.byId('mc-2fa-send').click();
  assert.deepEqual(t.calls.at(-1), { url: '/api/admin/clients/c_shop/2fa-reset', body: { code: '123456' } });
  assert.equal(t.byId('mc-2fa-state').textContent, 'On · Reset requested, waiting for the client');
  assert.equal(t.byId('mc-2fa-form').hidden, true);
  assert.match(t.byId('mc-2fa-msg').textContent, /24 hours to approve or decline/);
});

// Authenticator apps show a code as "123 456". The box also takes a recovery code, so it is not cleaned in the
// page: the code goes as typed, and the server reads it with or without the space
test('a code typed with a space is sent whole', async () => {
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': answer(200, { success: true, status: 'pending', owners: 1 }) });
  const r = makeResetRequest(t.p);
  r.show(client());
  await t.byId('mc-2fa-reset').click();
  t.byId('mc-2fa-code').value = ' 123 456 ';
  await t.byId('mc-2fa-send').click();
  assert.deepEqual(t.calls.at(-1), { url: '/api/admin/clients/c_shop/2fa-reset', body: { code: '123 456' } });
});

test('a refused request shows the server\'s words and keeps the form', async () => {
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': answer(401, { error: 'That code is not right.', field: 'code' }) });
  const r = makeResetRequest(t.p);
  r.show(client());
  await t.byId('mc-2fa-reset').click();
  t.byId('mc-2fa-code').value = '000000';
  await t.byId('mc-2fa-send').click();
  assert.equal(t.byId('mc-2fa-msg').textContent, 'That code is not right.');
  assert.equal(t.byId('mc-2fa-form').hidden, false);
  assert.equal(t.byId('mc-2fa-state').textContent, 'On');
});

test('when only some owners could be emailed, the drawer says how many', async () => {
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': answer(200, { success: true, status: 'pending', owners: 2, sent: 1 }) });
  const r = makeResetRequest(t.p);
  r.show(client());
  await t.byId('mc-2fa-reset').click();
  t.byId('mc-2fa-code').value = '123456';
  await t.byId('mc-2fa-send').click();
  assert.equal(t.byId('mc-2fa-msg').textContent, 'Sent to 1 of 2 owners. The other email could not be sent; try again later.');
  assert.equal(t.byId('mc-2fa-state').textContent, 'On · Reset requested, waiting for the client');
});

test('Open 2: when two or more emails could not be sent, the drawer says how many', async () => {
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': answer(200, { success: true, status: 'pending', owners: 3, sent: 1 }) });
  const r = makeResetRequest(t.p);
  r.show(client());
  await t.byId('mc-2fa-reset').click();
  t.byId('mc-2fa-code').value = '123456';
  await t.byId('mc-2fa-send').click();
  assert.equal(t.byId('mc-2fa-msg').textContent, 'Sent to 1 of 3 owners. The other 2 emails could not be sent; try again later.');
});

// ── The wiring ──
test('the page has the drawer block, its reminder, and the link page', () => {
  const html = dash('index.html');
  for (const id of ['mc-2fa', 'mc-2fa-state', 'mc-2fa-reset', 'mc-2fa-form', 'mc-2fa-code', 'mc-2fa-send', 'mc-2fa-msg',
    'twofa-reset-section', 'twofa-reset-text', 'twofa-reset-approve', 'twofa-reset-decline', 'twofa-reset-result']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /Confirm this request with the client first, using details already on file\./);
  assert.match(dash('modules.js'), /import \{ makeResetRequest, makeResetDecision \} from '\.\/twofa-reset\.js';/);
});

test('main.js opens the link page before any sign-in check, and fills the drawer block when a client opens', () => {
  const src = dash('main.js');
  const link = src.indexOf("params.get('twofa_reset')");
  assert.ok(link > 0 && link < src.indexOf("params.get('email_signin')"), 'the reset link is handled first');
  assert.match(src, /resetDecision\.open\(/);
  const open = src.indexOf('function openClientDrawer(cid) {');
  assert.match(src.slice(open, src.indexOf('\n}', open)), /resetRequest\.show\(c \|\| null\)/);
});

// P7: Enter in the admin's code sends the request, and a second press while it is busy sends nothing more
for (const [how, press] of [['Enter in the code', async (t) => { for (const f of t.byId('mc-2fa-code').listeners.keydown || []) await f({ key: 'Enter', preventDefault() {} }); }], ['Send', (t) => t.byId('mc-2fa-send').click()]]) {
  test(`P7: ${how} pressed twice while busy sends the reset request once`, async () => {
    const waiting = [];
    const t = page({ '/api/admin/clients/c_shop/2fa-reset': () => new Promise(r => waiting.push(() => r(answer(200, { success: true, status: 'pending', owners: 1, sent: 1 })()))) });
    const r = makeResetRequest(t.p);
    r.show(client());
    await t.byId('mc-2fa-reset').click();
    t.byId('mc-2fa-code').value = '123456';
    const presses = [press(t), press(t)];
    await new Promise(res => setTimeout(res, 0));
    waiting.splice(0).forEach(f => f());
    await Promise.all(presses);
    assert.equal(t.calls.filter(c => c.url.endsWith('/2fa-reset')).length, 1);
  });
}

// Final review: the admin opens another client while a reset request is out: its reply does not land there,
// and the other client's Send works
test('Final: a reset reply for one client does not land on another opened meanwhile', async () => {
  const waiting = [];
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': () => new Promise(r => waiting.push(() => r(answer(200, { success: true, status: 'pending', owners: 1, sent: 1 })()))) });
  const r = makeResetRequest(t.p);
  r.show(client());
  await t.byId('mc-2fa-reset').click();
  t.byId('mc-2fa-code').value = '123456';
  const sending = t.byId('mc-2fa-send').click();
  await new Promise(res => setTimeout(res, 0));
  const other = client({ clientId: 'c_other' });
  r.show(other);
  assert.equal(t.byId('mc-2fa-send').disabled, false, 'the other client\'s Send is not left disabled');
  waiting.splice(0).forEach(f => f());
  await sending;
  assert.equal(other.reset, null);
  assert.equal(t.byId('mc-2fa-state').textContent, 'On');
  assert.equal(t.byId('mc-2fa-msg').textContent, '');
});

// Open minors 6: the drawer knows a client by its id. The client list reloads, so the same client opened again
// is a new object: its reply still belongs to it, and its Send stays off until that reply
const heldRequest = () => {
  const waiting = [];
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': () => new Promise(r => waiting.push(() => r(answer(200, { success: true, status: 'pending', owners: 1, sent: 1 })()))) });
  const answerNow = () => waiting.splice(0).forEach(f => f());
  return { t, answerNow };
};
// Opens the client and presses Send. The request stays out; `sending` ends once it is answered (it comes back
// inside an object, because an async function that returns a promise waits for it)
const pressSend = async (t, r, c) => {
  r.show(c);
  await t.byId('mc-2fa-reset').click();
  t.byId('mc-2fa-code').value = '123456';
  const sending = t.byId('mc-2fa-send').click();
  await new Promise(res => setTimeout(res, 0));
  return { sending };
};
test('Open 6: a client opened again while its reset request is out still gets the reply', async () => {
  const { t, answerNow } = heldRequest();
  const r = makeResetRequest(t.p);
  const { sending } = await pressSend(t, r, client());
  const again = client();
  r.show(again);
  answerNow();
  await sending;
  assert.equal(again.reset?.status, 'pending');
  assert.equal(t.byId('mc-2fa-state').textContent, 'On · Reset requested, waiting for the client');
  assert.match(t.byId('mc-2fa-msg').textContent, /^Sent\. /);
});

test('Open 6: Send stays off for a client whose request is still out, so a second code is not spent', async () => {
  const { t, answerNow } = heldRequest();
  const r = makeResetRequest(t.p);
  const { sending } = await pressSend(t, r, client());
  r.show(client());
  assert.equal(t.byId('mc-2fa-send').disabled, true, 'off after the client is opened again');
  await t.byId('mc-2fa-reset').click();
  t.byId('mc-2fa-code').value = '654321';
  // Not awaited before the count: if a second request did go out, it would wait for an answer too
  const second = t.byId('mc-2fa-send').click();
  await new Promise(res => setTimeout(res, 0));
  const requests = t.calls.filter(c => c.url.endsWith('/2fa-reset')).length;
  answerNow();
  await Promise.all([sending, second]);
  assert.equal(requests, 1, 'one request, not two');
  assert.equal(t.byId('mc-2fa-send').disabled, false, 'on again once the reply is in');
});

test('Open 6: once the reply is in, the client opened again can send a new request', async () => {
  const { t, answerNow } = heldRequest();
  const r = makeResetRequest(t.p);
  const { sending } = await pressSend(t, r, client());
  answerNow();
  await sending;
  r.show(client());
  assert.equal(t.byId('mc-2fa-send').disabled, false, 'its request is no longer out');
});

test('Open 6: a reply for one client does not switch Send back on for another whose request is still out', async () => {
  const held = { c_shop: [], c_other: [] };
  const hold = (id) => () => new Promise(r => held[id].push(() => r(answer(200, { success: true, status: 'pending', owners: 1, sent: 1 })())));
  const t = page({ '/api/admin/clients/c_shop/2fa-reset': hold('c_shop'), '/api/admin/clients/c_other/2fa-reset': hold('c_other') });
  const r = makeResetRequest(t.p);
  const first = await pressSend(t, r, client());
  const second = await pressSend(t, r, client({ clientId: 'c_other' }));
  assert.equal(t.calls.filter(c => c.url.endsWith('/2fa-reset')).length, 2, 'both requests are out');
  held.c_shop.splice(0).forEach(f => f());
  await first.sending;
  assert.equal(t.byId('mc-2fa-send').disabled, true, 'still off: that reply was for the first client');
  held.c_other.splice(0).forEach(f => f());
  await second.sending;
  assert.equal(t.byId('mc-2fa-send').disabled, false, 'on again once its own reply is in');
});
