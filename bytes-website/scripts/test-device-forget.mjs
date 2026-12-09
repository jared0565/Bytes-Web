// "Forget this device": the admin's 30-day 2FA trust, forgotten from the avatar menu ("Forget this device
// and log out") or from the login screen ("Forget this device"). The trust is the token the dashboard
// stores (bytes_device_trust); the server deletes its record on POST /api/auth/logout with
// { forgetDevice: true, trustToken } and replies forgotten: true.
//
// The rule these tests hold the page to: it says "forgotten" only when the server said so. Any other
// reply (an older server's plain { success: true }, an error, no connection) touches nothing: the token
// stays, the session stays, nothing reloads, and the failure is said where it can be seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeDeviceForget } from '../public/dashboard/device-forget.js';

const here = dirname(fileURLToPath(import.meta.url));
const dash = (f) => readFileSync(join(here, '..', 'public', 'dashboard', f), 'utf8');

const NOTICE_TITLE = 'Device forgotten';
const NOTICE_TEXT = 'This device was forgotten. If two-factor authentication is on, your next sign-in will ask for your code.'; // true whether 2FA is on or off (a client can turn it off)
const FAILED = 'This device could not be forgotten. Check your connection and try again.';
const TOKEN = '11111111-2222-4333-8444-555555555555';

function element() {
  const attrs = new Map();
  return {
    hidden: false, disabled: false, textContent: '', innerText: '', listeners: {}, focused: 0,
    addEventListener(type, f) { this.listeners[type] = f; },
    setAttribute(k, v) { attrs.set(k, String(v)); }, removeAttribute(k) { attrs.delete(k); }, getAttribute: (k) => attrs.get(k) ?? null,
    focus() { this.focused++; },
  };
}
function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

// A page with the stored keys given, and a server whose reply each test sets: an object { ok, status, json },
// a function returning a promise (for a reply that has not come yet), or an Error for no connection.
function page({ stored = {}, role = 'admin', reply = { ok: true, status: 200, json: { success: true, forgotten: true } } } = {}) {
  const els = new Map();
  const byId = (id) => { if (!els.has(id)) els.set(id, element()); return els.get(id); };
  const calls = [], notices = [], reloads = [];
  const p = {
    document: { getElementById: byId },
    localStorage: storage({ bytes_device_trust: TOKEN, bytes_session_jwt: 'jwt', agency_user_role: role, ...stored }),
    sessionStorage: storage(),
    location: { reload: () => reloads.push(1) },
    API_BASE: 'API',
    apiFetch: async (url, opts) => {
      calls.push({ url, opts });
      const r = typeof p.reply === 'function' ? await p.reply() : p.reply;
      if (r instanceof Error) throw r;
      return { ok: r.ok, status: r.status, json: async () => r.json || {} };
    },
    showLoginNotice: (title, text) => { notices.push({ title, text }); return true; },
    loginError: byId('login-error'),
    getRole: () => role,
    reply,
  };
  return { p, byId, calls, notices, reloads, forgetter: makeDeviceForget(p) };
}
const click = async (el) => { await el.listeners.click?.({ preventDefault() {}, stopPropagation() {} }); };
const FAILURES = [
  ['a 200 without forgotten (an older server)', { ok: true, status: 200, json: { success: true } }],
  ['a 500', { ok: false, status: 500, json: { error: 'Could not forget this device.' } }],
  ['no connection', new Error('offline')],
];

test('forget is true only when the server says forgotten', async () => {
  assert.equal(await page().forgetter.forget(), true);
  for (const [why, reply] of FAILURES) assert.equal(await page({ reply }).forgetter.forget(), false, why);
});

test('the request is a POST to logout naming the stored token', async () => {
  const t = page();
  await t.forgetter.forget();
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, 'API/api/auth/logout');
  assert.equal(t.calls[0].opts.method, 'POST');
  assert.match(t.calls[0].opts.headers['Content-Type'], /application\/json/);
  assert.deepEqual(JSON.parse(t.calls[0].opts.body), { forgetDevice: true, trustToken: TOKEN });
});

test('menu: success clears the three keys, leaves the flag and reloads', async () => {
  const t = page();
  t.forgetter.wireMenuItem();
  await click(t.byId('dd-forget-device'));
  for (const k of ['bytes_device_trust', 'bytes_session_jwt', 'agency_user_role']) assert.equal(t.p.localStorage.getItem(k), null, k);
  assert.equal(t.p.sessionStorage.getItem('device_forgotten'), '1');
  assert.equal(t.reloads.length, 1);
});

for (const [why, reply] of FAILURES) {
  test(`menu: ${why} touches nothing, does not reload, and says so outside the menu`, async () => {
    const t = page({ reply });
    t.forgetter.wireMenuItem();
    await click(t.byId('dd-forget-device'));
    assert.equal(t.p.localStorage.getItem('bytes_device_trust'), TOKEN);
    assert.equal(t.p.localStorage.getItem('bytes_session_jwt'), 'jwt');
    assert.equal(t.p.localStorage.getItem('agency_user_role'), 'admin');
    assert.equal(t.p.sessionStorage.getItem('device_forgotten'), null);
    assert.equal(t.reloads.length, 0);
    const status = t.byId('device-forget-status');
    assert.equal(status.textContent, FAILED);
    assert.equal(status.hidden, false);
    const item = t.byId('dd-forget-device');
    assert.equal(item.disabled, false, 'the item can be tried again');
    assert.equal(item.getAttribute('aria-busy'), null);
    assert.equal(t.byId('user-avatar-btn').focused, 1, 'focus goes back to the avatar');
  });
}

test('menu: the item is busy while it waits, and a second click sends nothing more', async () => {
  let answer;
  const t = page({ reply: () => new Promise(r => { answer = r; }) });
  t.forgetter.wireMenuItem();
  const item = t.byId('dd-forget-device');
  const first = click(item), second = click(item);
  await new Promise(r => setImmediate(r));
  assert.equal(item.disabled, true);
  assert.equal(item.getAttribute('aria-busy'), 'true');
  answer({ ok: true, status: 200, json: { success: true, forgotten: true } });
  await Promise.all([first, second]);
  assert.equal(t.calls.length, 1);
  assert.equal(t.reloads.length, 1);
});

// Two tabs: tab A forgets and reloads; tab B still shows the item, but the shared token is gone. B must not
// say "Check your connection" about a device that is already forgotten.
test('menu: a tab whose token another tab already forgot logs out and says forgotten, asking nothing', async () => {
  const t = page();
  t.forgetter.wireMenuItem();
  t.p.localStorage.removeItem('bytes_device_trust');           // the other tab forgot it
  await click(t.byId('dd-forget-device'));
  assert.equal(t.calls.length, 0, 'no request without a token');
  assert.equal(t.p.localStorage.getItem('bytes_session_jwt'), null);
  assert.equal(t.p.localStorage.getItem('agency_user_role'), null);
  assert.equal(t.p.sessionStorage.getItem('device_forgotten'), '1');
  assert.equal(t.reloads.length, 1);
  assert.equal(t.byId('device-forget-status').textContent, '');
});

test('login screen: a button whose token another tab already forgot says forgotten, asking nothing', async () => {
  const t = page();
  t.forgetter.wireLoginButton();
  t.p.localStorage.removeItem('bytes_device_trust');
  await click(t.byId('login-forget-device'));
  assert.equal(t.calls.length, 0);
  assert.equal(t.byId('login-forget-device').hidden, true);
  assert.deepEqual(t.notices, [{ title: NOTICE_TITLE, text: NOTICE_TEXT }]);
  assert.notEqual(t.p.loginError.innerText, FAILED);
});

test('login screen: the button shows only when this browser is remembered', () => {
  const on = page();
  on.forgetter.wireLoginButton();
  assert.equal(on.byId('login-forget-device').hidden, false);
  const off = page({ stored: { bytes_device_trust: undefined } });
  off.p.localStorage.removeItem('bytes_device_trust');
  off.forgetter.wireLoginButton();
  assert.equal(off.byId('login-forget-device').hidden, true);
});

test('login screen: success forgets the token, hides the button and shows the notice', async () => {
  const t = page();
  t.forgetter.wireLoginButton();
  await click(t.byId('login-forget-device'));
  assert.equal(t.p.localStorage.getItem('bytes_device_trust'), null);
  assert.equal(t.byId('login-forget-device').hidden, true);
  assert.deepEqual(t.notices, [{ title: NOTICE_TITLE, text: NOTICE_TEXT }]);
  assert.equal(t.reloads.length, 0);
});

for (const [why, reply] of FAILURES) {
  test(`login screen: ${why} keeps the token and says so`, async () => {
    const t = page({ reply });
    t.forgetter.wireLoginButton();
    await click(t.byId('login-forget-device'));
    assert.equal(t.p.localStorage.getItem('bytes_device_trust'), TOKEN);
    assert.equal(t.byId('login-forget-device').hidden, false);
    assert.equal(t.p.loginError.innerText, FAILED);
    assert.deepEqual(t.notices, []);
  });
}

test('the notice after the reload shows once', () => {
  const t = page();
  t.p.sessionStorage.setItem('device_forgotten', '1');
  t.forgetter.showForgottenNotice();
  t.forgetter.showForgottenNotice();
  assert.deepEqual(t.notices, [{ title: NOTICE_TITLE, text: NOTICE_TEXT }]);
  assert.equal(t.p.sessionStorage.getItem('device_forgotten'), null);
});

// Anyone (admin or client) whose stored trust the server confirms is current for them: a token the server
// no longer honours (the authenticator changed, or another account's) shows nothing
test('the menu item is shown only when the server confirms this browser is remembered for this user', async () => {
  const cases = [
    ['admin', true, { ok: true, status: 200, json: { trustedForMe: true } }, false],
    ['client', true, { ok: true, status: 200, json: { trustedForMe: true } }, false],
    ['admin', true, { ok: true, status: 200, json: { trustedForMe: false } }, true],
    ['admin', true, new Error('offline'), true],
    ['admin', false, { ok: true, status: 200, json: { trustedForMe: true } }, true],
  ];
  for (const [role, remembered, reply, hidden] of cases) {
    const t = page({ role, reply });
    if (!remembered) t.p.localStorage.removeItem('bytes_device_trust');
    await t.forgetter.syncMenuItem();
    assert.equal(t.byId('dd-forget-device').hidden, hidden, `${role}, remembered ${remembered}, ${JSON.stringify(reply)}`);
    if (remembered) {
      assert.equal(t.calls[0].url, 'API/api/account/device-status');
      assert.equal(JSON.parse(t.calls[0].opts.body).trustToken, TOKEN);
    } else assert.equal(t.calls.length, 0, 'no token, nothing asked');
  }
});

test('the Account page\'s "Forget this device and log out" works as the menu item does', async () => {
  const t = page();
  t.forgetter.wireMenuItem('acc-device-forget');
  await click(t.byId('acc-device-forget'));
  assert.equal(t.calls[0].url, 'API/api/auth/logout');
  assert.equal(t.reloads.length, 1);
  assert.equal(t.p.localStorage.getItem('bytes_device_trust'), null);
});

test('main.js builds and wires the module, and shows the notice before anything else on load', async () => {
  globalThis.window = {};
  await import('../public/dashboard/modules.js?device-forget');
  assert.equal(globalThis.window.makeDeviceForget, makeDeviceForget);
  delete globalThis.window;
  const main = dash('main.js');
  assert.match(main, /^const deviceForget = makeDeviceForget\(\{\r?$/m);
  assert.match(main, /^deviceForget\.wireMenuItem\(\);\r?$/m);
  assert.match(main, /^deviceForget\.wireLoginButton\(\);\r?$/m);
  const boot = main.indexOf('(async () => {\n') >= 0 ? main.indexOf('(async () => {\n') : main.indexOf('(async () => {\r\n');
  const notice = main.indexOf('deviceForget.showForgottenNotice();', boot);
  assert.ok(boot > 0 && notice > boot && notice < main.indexOf("params.get('session_grant')", boot), 'the notice is shown first thing on load');
  const show = main.indexOf('function showDashboard() {');
  assert.ok(main.indexOf('deviceForget.syncMenuItem();', show) > show && main.indexOf('deviceForget.syncMenuItem();', show) < main.indexOf('\n}', show));
});

test('index.html carries the exact wording and the alert line', () => {
  const html = dash('index.html');
  assert.match(html, /<button[^>]*class="dropdown-item[^"]*"[^>]*id="dd-forget-device"[^>]*hidden[^>]*>[\s\S]*?Forget this device and log out\s*<\/button>/);
  assert.match(html, /<button[^>]*id="login-forget-device"[^>]*hidden[^>]*>\s*(<span>)?Forget this device(<\/span>)?\s*<\/button>/);
  assert.match(html, /<p[^>]*id="device-forget-status"[^>]*role="alert"[^>]*hidden/);
  for (const s of [NOTICE_TITLE, NOTICE_TEXT, FAILED]) assert.ok(!/—/.test(s));
});
