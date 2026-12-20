// Account settings (PR 1): the avatar menu's page holds only the signed-in person's own Profile, Security
// and Preferences, apart from the business settings. These tests drive account.js against a fake page and
// a fake server, and read index.html / main.js for the wiring.
//
// The rules they hold the page to: it says "Saved" only after the server said OK, and "This device:
// remembered" only after the server said this browser's trust is current for this user.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAccountPage, downscaleImage, wireAvatarMenu, setRecoveryInput, wireCodeBoxes, AFTER_SIGNIN_KEY, takeAfterSigninView } from '../public/dashboard/account.js';

const here = dirname(fileURLToPath(import.meta.url));
const dash = (f) => readFileSync(join(here, '..', 'public', 'dashboard', f), 'utf8');
const TOKEN = '11111111-2222-4333-8444-555555555555';

function element(tag = 'div') {
  const attrs = new Map();
  const el = {
    tagName: tag.toUpperCase(), hidden: false, disabled: false, textContent: '', value: '', src: '', href: '', checked: false,
    children: [], listeners: {}, focused: 0, files: [], style: {}, dataset: {},
    addEventListener(type, f) { (this.listeners[type] ||= []).push(f); },
    setAttribute(k, v) { attrs.set(k, String(v)); }, removeAttribute(k) { attrs.delete(k); }, getAttribute: (k) => attrs.get(k) ?? null,
    hasAttribute: (k) => attrs.has(k),
    focus() { this.focused++; }, click() { return fire(this, 'click'); },
    appendChild(c) { this.children.push(c); return c; },
    replaceChildren(...c) { this.children = c; },
    contains(x) { return x === this || this.children.includes(x); },
  };
  return el;
}
async function fire(el, type, ev = {}) {
  for (const f of el.listeners[type] || []) await f({ preventDefault() {}, stopPropagation() {}, target: el, ...ev });
}
function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
const ME = {
  admin: { role: 'admin', hasProfile: true, name: 'Bea Boss', picture: '', signInEmail: 'boss@bytesfx.test', twoFactor: { enabled: true, required: true, recoveryLeft: 0 } },
  adminCodes: { role: 'admin', hasProfile: true, name: 'Bea Boss', picture: 'https://api/api/avatar/x', signInEmail: 'boss@bytesfx.test', twoFactor: { enabled: true, required: true, recoveryLeft: 7 } },
  client: { role: 'client', hasProfile: true, name: '', picture: '', signInEmail: 'client@shop.test', twoFactor: { enabled: false, required: false, recoveryLeft: 0 } },
  key: { role: 'admin', hasProfile: false, name: '', picture: '', signInEmail: '', twoFactor: { enabled: false, required: true, recoveryLeft: 0 } },
};

// A page and a server. replies: { 'METHOD path': reply | (opts) => reply }, a reply being { ok, status, json } or an Error.
function page({ me = ME.admin, stored = {}, replies = {}, render = true } = {}) {
  const els = new Map();
  const byId = (id) => { if (!els.has(id)) els.set(id, element()); return els.get(id); };
  const calls = [], saved = [], themes = [], loggedOut = [], copied = [], downloads = [], deviceChanges = [];
  const p = {
    document: { getElementById: byId, createElement: (t) => element(t) },
    localStorage: storage({ bytes_session_jwt: 'jwt', ...stored }),
    sessionStorage: storage(),
    API_BASE: 'API',
    apiFetch: async (url, opts = {}) => {
      calls.push({ url, opts });
      const key = `${opts.method || 'GET'} ${url.replace('API', '')}`;
      let r = replies[key] ?? { ok: true, status: 200, json: { success: true } };
      if (typeof r === 'function') r = await r(opts);
      if (r instanceof Error) throw r;
      return { ok: r.ok, status: r.status, json: async () => r.json || {} };
    },
    onProfileSaved: (x) => saved.push(x),
    setTheme: (dark) => themes.push(dark), getTheme: () => 'dark',
    logOut: () => loggedOut.push(1),
    renderQr: (uri) => `data:qr,${uri}`,
    clipboard: { writeText: async (t) => copied.push(t) },
    download: (name, text) => downloads.push({ name, text }),
    downscale: async (file) => ({ type: 'image/webp', size: 1000, name: 'x', fromFile: file }),
    now: () => 1_000_000,
    onDeviceChanged: () => deviceChanges.push(1),
  };
  const acc = makeAccountPage(p);
  if (render) acc.render(me);
  return { p, byId, calls, saved, themes, loggedOut, copied, downloads, deviceChanges, acc };
}
const last = (t, path) => [...t.calls].reverse().find(c => c.url === 'API' + path);

test('the page holds only Profile, Security and Preferences: no business setting is read or shown', () => {
  const html = dash('index.html');
  const start = html.indexOf('<section id="account-view"');
  const section = html.slice(start, html.indexOf('</section>', start));
  assert.ok(start > 0, 'index.html has the account view');
  for (const id of ['acc-profile-card', 'acc-security-card', 'acc-prefs-card']) assert.match(section, new RegExp(`id="${id}"`));
  for (const business of ['company', 'widget', 'branding', 'chatbot', 'plan', 'alert']) assert.doesNotMatch(section, new RegExp(`id="[^"]*${business}`, 'i'), business);
  const t = page();
  assert.ok(t.calls.every(c => !/settings|client|chatbot/.test(c.url)), t.calls.map(c => c.url).join());
});

test('the profile shows the name, the email read-only, and the ways to sign in for the role', () => {
  let t = page();
  assert.equal(t.byId('acc-name').value, 'Bea Boss');
  assert.equal(t.byId('acc-email').textContent, 'boss@bytesfx.test');
  assert.match(t.byId('acc-signin-ways').textContent, /Google or LinkedIn/);
  assert.doesNotMatch(t.byId('acc-signin-ways').textContent, /link sent/);
  t = page({ me: ME.client });
  assert.match(t.byId('acc-signin-ways').textContent, /sign-in link sent to it/);
  assert.match(dash('index.html'), /Your email is how you sign in\. It can't be changed here\./);
});

test('Save is disabled until the name changes', async () => {
  const t = page();
  assert.equal(t.byId('acc-name-save').disabled, true);
  t.byId('acc-name').value = 'Bea B.';
  await fire(t.byId('acc-name'), 'input');
  assert.equal(t.byId('acc-name-save').disabled, false);
  t.byId('acc-name').value = 'Bea Boss';
  await fire(t.byId('acc-name'), 'input');
  assert.equal(t.byId('acc-name-save').disabled, true);
});

test('"Saved" shows only after the server answers OK; a 400 shows its error under the field; no connection says so', async () => {
  let t = page({ replies: { 'PUT /api/account/profile': { ok: true, status: 200, json: { success: true, name: 'Bea B.', picture: '' } } } });
  t.byId('acc-name').value = 'Bea B.'; await fire(t.byId('acc-name'), 'input');
  await t.acc.saveName();
  assert.equal(JSON.parse(last(t, '/api/account/profile').opts.body).name, 'Bea B.');
  assert.equal(last(t, '/api/account/profile').opts.method, 'PUT');
  assert.equal(t.byId('acc-name-status').textContent, 'Saved');
  assert.deepEqual(t.saved, [{ name: 'Bea B.' }]);
  assert.equal(t.byId('acc-name-save').disabled, true);

  t = page({ replies: { 'PUT /api/account/profile': { ok: false, status: 400, json: { error: 'Enter your name.', field: 'name' } } } });
  t.byId('acc-name').value = '  '; await fire(t.byId('acc-name'), 'input');
  await t.acc.saveName();
  assert.equal(t.byId('acc-name-status').textContent, '');
  assert.equal(t.byId('acc-name-error').textContent, 'Enter your name.');
  assert.deepEqual(t.saved, []);

  t = page({ replies: { 'PUT /api/account/profile': new Error('offline') } });
  t.byId('acc-name').value = 'X'; await fire(t.byId('acc-name'), 'input');
  await t.acc.saveName();
  assert.notEqual(t.byId('acc-name-status').textContent, 'Saved');
  assert.match(t.byId('acc-name-error').textContent, /connection/i);
});

test('a key session shows "This sign-in has no account profile." and only Preferences', () => {
  const t = page({ me: ME.key });
  assert.equal(t.byId('acc-no-profile').hidden, false);
  assert.equal(t.byId('acc-profile-card').hidden, true);
  assert.equal(t.byId('acc-security-card').hidden, true);
  assert.equal(t.byId('acc-prefs-card').hidden, false);
  assert.match(dash('index.html'), /This sign-in has no account profile\./);
});

test('2FA: an admin with no recovery codes sees "No recovery codes yet" and Create recovery codes; with codes, the count', () => {
  let t = page();
  assert.match(t.byId('acc-2fa-state').textContent, /On \(required for admins\)/);
  assert.match(t.byId('acc-2fa-state').textContent, /No recovery codes yet/);
  assert.equal(t.byId('acc-2fa-create').hidden, false);
  assert.equal(t.byId('acc-2fa-new').hidden, true);
  t = page({ me: ME.adminCodes });
  assert.match(t.byId('acc-2fa-state').textContent, /7 recovery codes left/);
  assert.equal(t.byId('acc-2fa-create').hidden, true);
  assert.equal(t.byId('acc-2fa-new').hidden, false);
  assert.equal(t.byId('acc-2fa-off').hidden, true, 'admins cannot turn 2FA off');
  t = page({ me: ME.client });
  assert.match(t.byId('acc-2fa-state').textContent, /^Off/);
});

test('making recovery codes asks for a code, then shows the codes once, with Copy and Download, and keeps none', async () => {
  const codes = Array.from({ length: 10 }, (_, i) => `AAAA-BBB${i + 2}`.slice(0, 9));
  const t = page({ replies: { 'POST /api/account/2fa/recovery': (o) => JSON.parse(o.body).code === '123456' ? { ok: true, status: 200, json: { success: true, codes } } : { ok: false, status: 401, json: { error: 'That code is not right.' } } } });
  await t.byId('acc-2fa-create').click();
  assert.equal(t.byId('acc-2fa-code-form').hidden, false);
  t.byId('acc-2fa-code').value = '000000';
  await t.byId('acc-2fa-code-submit').click();
  assert.equal(t.byId('acc-2fa-error').textContent, 'That code is not right.');
  assert.equal(t.byId('acc-codes').hidden, true);
  t.byId('acc-2fa-code').value = '123456';
  await t.byId('acc-2fa-code-submit').click();
  assert.equal(t.byId('acc-codes').hidden, false);
  assert.deepEqual(t.byId('acc-codes-list').children.map(c => c.textContent), codes);
  await t.byId('acc-codes-copy').click();
  assert.equal(t.copied[0], codes.join('\n'));
  await t.byId('acc-codes-download').click();
  assert.equal(t.downloads[0].name, 'bytesfx-recovery-codes.txt');
  assert.ok(codes.every(c => t.downloads[0].text.includes(c)));
  await t.byId('acc-codes-done').click();
  assert.equal(t.byId('acc-codes').hidden, true);
  assert.deepEqual(t.byId('acc-codes-list').children, []);
  assert.ok(![...t.p.localStorage.m.values(), ...t.p.sessionStorage.m.values()].some(v => String(v).includes('AAAA')));
  assert.match(t.byId('acc-2fa-state').textContent, /10 recovery codes left/);
});

test('replace: a stale sign-in is asked to sign in again, and the way back is kept for after any sign-in', async () => {
  const t = page({ replies: { 'POST /api/account/2fa/replace/start': { ok: false, status: 403, json: { error: 'For your security, sign in again to do this.', reauth: true } } } });
  await t.byId('acc-2fa-replace').click();
  assert.equal(t.byId('acc-reauth').hidden, false);
  await t.byId('acc-reauth-btn').click();
  assert.equal(t.loggedOut.length, 1);
  const kept = JSON.parse(t.p.localStorage.getItem(AFTER_SIGNIN_KEY));
  assert.equal(kept.view, 'account');
  assert.equal(takeAfterSigninView(t.p.localStorage, () => 1_000_000 + 60_000), 'account');
  assert.equal(t.p.localStorage.getItem(AFTER_SIGNIN_KEY), null, 'used once');
  t.p.localStorage.setItem(AFTER_SIGNIN_KEY, JSON.stringify({ view: 'account', until: 5 }));
  assert.equal(takeAfterSigninView(t.p.localStorage, () => 10), null, 'expired');
});

test('replace: the new QR, key and phone link show; the old code and a new-app code confirm, and the codes show', async () => {
  const uri = 'otpauth://totp/BytesFX:boss?secret=NEWSECRET';
  const codes = Array.from({ length: 10 }, () => 'CCCC-DDDD');
  const t = page({ replies: {
    'POST /api/account/2fa/replace/start': { ok: true, status: 200, json: { success: true, uri, secret: 'NEWSECRET' } },
    'POST /api/account/2fa/replace/confirm': { ok: true, status: 200, json: { success: true, codes } },
  } });
  await t.byId('acc-2fa-replace').click();
  assert.equal(t.byId('acc-replace').hidden, false);
  assert.equal(t.byId('acc-replace-qr').src, `data:qr,${uri}`);
  assert.equal(t.byId('acc-replace-secret').textContent, 'NEWSECRET');
  assert.equal(t.byId('acc-replace-link').href, uri);
  t.byId('acc-replace-old').value = '111111'; t.byId('acc-replace-new').value = '222222';
  await t.byId('acc-replace-confirm').click();
  assert.deepEqual(JSON.parse(last(t, '/api/account/2fa/replace/confirm').opts.body), { code: '111111', newCode: '222222' });
  assert.equal(t.byId('acc-replace').hidden, true);
  assert.equal(t.byId('acc-codes').hidden, false);
});

test('"This device" shows only when device-status says trustedForMe', async () => {
  let t = page({ stored: { bytes_device_trust: TOKEN }, replies: { 'POST /api/account/device-status': { ok: true, status: 200, json: { trustedForMe: true } } } });
  await t.acc.refreshDevice();
  assert.equal(t.byId('acc-device-row').hidden, false);
  assert.equal(JSON.parse(last(t, '/api/account/device-status').opts.body).trustToken, TOKEN);
  t = page({ stored: { bytes_device_trust: TOKEN }, replies: { 'POST /api/account/device-status': { ok: true, status: 200, json: { trustedForMe: false } } } });
  await t.acc.refreshDevice();
  assert.equal(t.byId('acc-device-row').hidden, true);
  t = page({ stored: { bytes_device_trust: TOKEN }, replies: { 'POST /api/account/device-status': new Error('offline') } });
  await t.acc.refreshDevice();
  assert.equal(t.byId('acc-device-row').hidden, true);
  t = page();
  await t.acc.refreshDevice();
  assert.equal(t.byId('acc-device-row').hidden, true);
  assert.equal(last(t, '/api/account/device-status'), undefined, 'no token, nothing asked');
});

test('the photo is downscaled before upload, sent as its own type, and the new picture is shown', async () => {
  const t = page({ replies: { 'PUT /api/account/photo': { ok: true, status: 200, json: { success: true, picture: 'https://api/api/avatar/new' } } } });
  await t.acc.uploadPhoto({ type: 'image/jpeg', size: 6_000_000, name: 'phone.jpg' });
  const call = last(t, '/api/account/photo');
  assert.equal(call.opts.method, 'PUT');
  assert.equal(call.opts.headers['Content-Type'], 'image/webp');
  assert.equal(call.opts.body.fromFile.name, 'phone.jpg', 'the downscaled image is what is sent');
  assert.equal(t.byId('acc-photo-img').src, 'https://api/api/avatar/new');
  assert.deepEqual(t.saved, [{ picture: 'https://api/api/avatar/new' }]);
});

test('a photo that is not an image, or over 15 MB, is refused here; a failed upload keeps the old photo and says why', async () => {
  let t = page({ me: ME.adminCodes });
  await t.acc.uploadPhoto({ type: 'image/svg+xml', size: 100, name: 'x.svg' });
  assert.match(t.byId('acc-photo-status').textContent, /JPG, PNG or WebP/);
  await t.acc.uploadPhoto({ type: 'image/png', size: 16 * 1024 * 1024, name: 'big.png' });
  assert.match(t.byId('acc-photo-status').textContent, /too large/i);
  assert.equal(last(t, '/api/account/photo'), undefined);
  t = page({ me: ME.adminCodes, replies: { 'PUT /api/account/photo': { ok: false, status: 429, json: { error: 'Too many photo uploads. Try again in an hour.' } } } });
  await t.acc.uploadPhoto({ type: 'image/png', size: 100, name: 'a.png' });
  assert.equal(t.byId('acc-photo-status').textContent, 'Too many photo uploads. Try again in an hour.');
  assert.equal(t.byId('acc-photo-img').src, 'https://api/api/avatar/x');
  assert.deepEqual(t.saved, []);
});

test('remove photo, and "use my Google/LinkedIn name and photo", send what the server expects', async () => {
  const t = page({ me: ME.adminCodes });
  await t.byId('acc-photo-remove').click();
  assert.equal(last(t, '/api/account/photo').opts.method, 'DELETE');
  assert.deepEqual(t.saved, [{ picture: '' }]);
  await t.byId('acc-photo-reset').click();
  assert.deepEqual(JSON.parse(last(t, '/api/account/profile').opts.body), { resetPhoto: true });
  await t.byId('acc-name-reset').click();
  assert.deepEqual(JSON.parse(last(t, '/api/account/profile').opts.body), { resetName: true });
});

test('downscaleImage: at most 512 px on the long side, re-encoded, with JPEG when WebP cannot be made', async () => {
  const drawn = [];
  const deps = {
    createImageBitmap: async () => ({ width: 4032, height: 3024, close() {} }),
    OffscreenCanvas: class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return { drawImage: (...a) => drawn.push(a) }; }
      async convertToBlob({ type }) { return { type: type === 'image/webp' ? 'image/png' : type, size: 9 }; } },
  };
  const blob = await downscaleImage({ type: 'image/jpeg' }, {}, deps);
  assert.equal(drawn[0][3], 512);
  assert.equal(drawn[0][4], 384);
  assert.equal(blob.type, 'image/jpeg', 'a browser that cannot encode WebP gets JPEG');
});

test('the theme switch: Dark and Light, pressed as the theme is', async () => {
  const t = page();
  assert.equal(t.byId('acc-theme-dark').getAttribute('aria-pressed'), 'true');
  assert.equal(t.byId('acc-theme-light').getAttribute('aria-pressed'), 'false');
  await t.byId('acc-theme-light').click();
  assert.deepEqual(t.themes, [false]);
});

test('the avatar menu: the button says whether it is open; Escape closes it and returns focus; a click outside closes it', async () => {
  const doc = { listeners: {}, addEventListener(type, f) { (this.listeners[type] ||= []).push(f); } };
  const btn = element('button'), menu = element('div');
  menu.classList = { s: new Set(), toggle(c, on) { const v = on ?? !this.s.has(c); v ? this.s.add(c) : this.s.delete(c); return v; }, remove(c) { this.s.delete(c); }, contains(c) { return this.s.has(c); } };
  doc.getElementById = (id) => ({ 'user-avatar-btn': btn, 'user-dropdown-menu': menu })[id];
  wireAvatarMenu({ document: doc });
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  await fire(btn, 'click');
  assert.equal(menu.classList.contains('open'), true);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  for (const f of doc.listeners.keydown) await f({ key: 'Escape' });
  assert.equal(menu.classList.contains('open'), false);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(btn.focused, 1);
  await fire(btn, 'click');
  for (const f of doc.listeners.click) await f({ target: {} });
  assert.equal(menu.classList.contains('open'), false);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.match(dash('index.html'), /id="user-avatar-btn"[^>]*aria-expanded="false"[^>]*aria-controls="user-dropdown-menu"|aria-controls="user-dropdown-menu"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(dash('index.html'), /aria-haspopup="menu"/);
});

test('the menu item reads "Account settings" and opens the page; the cog is shown to clients as "Business settings"', () => {
  const html = dash('index.html'), main = dash('main.js');
  assert.match(html, /id="dd-account-settings"[\s\S]{0,400}?Account settings\s*<\/button>/);
  assert.doesNotMatch(html, /Profile Settings/);
  assert.match(main, /getElementById\('dd-account-settings'\)\.addEventListener\('click'[\s\S]{0,200}?switchView\('account'\)/);
  assert.match(main, /account: 'Account settings'/);
  assert.match(main, /cog\.title = 'Business settings'/);
  assert.doesNotMatch(main, /cog\.style\.display = 'none'/);
});

test('the verify screen accepts a recovery code: inputmode and placeholder swap', () => {
  const input = element('input');
  setRecoveryInput(input, true);
  assert.equal(input.getAttribute('inputmode'), 'text');
  assert.equal(input.getAttribute('placeholder'), 'XXXX-XXXX');
  setRecoveryInput(input, false);
  assert.equal(input.getAttribute('inputmode'), 'numeric');
  assert.equal(input.getAttribute('placeholder'), '000000');
  assert.equal(input.getAttribute('maxlength'), null, 'the box is 11 wide in index.html either way; wireCodeBoxes keeps a numeric one to six digits');
  assert.match(dash('index.html'), /id="totp-use-recovery"[^>]*>\s*Use a recovery code\s*</);
  assert.match(dash('main.js'), /setRecoveryInput\(/);
  assert.doesNotMatch(dash('main.js'), /locked for 24 hours/, 'the lock message is the server\'s');
});

// Authenticator apps show a code as "123 456", and a copied code can come with spaces around it. A box that
// stops at 6 characters cuts that before any script sees it ("123 45", which can never be right and counts as
// a wrong code). So every code box is 11 wide, and a box for digits only is kept to six digits by a script.
test('every code box has room for a code pasted with its spaces', () => {
  const boxes = [...dash('index.html').matchAll(/<input\b[^>]*\sautocomplete="one-time-code"[^>]*>/g)].map(m => m[0]);
  assert.equal(boxes.length, 8, 'the code boxes on the page');
  for (const tag of boxes) assert.match(tag, /\smaxlength="11"/, tag);
  assert.equal(boxes.filter(tag => /\sinputmode="numeric"/.test(tag)).length, 5, 'the boxes that take a 6-digit code only');
});

test('a box for a 6-digit code keeps the digits only, at most six; a box that also takes a recovery code is left as typed', async () => {
  const box = (attrs) => { const el = element('input'); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const digits = box({ inputmode: 'numeric', autocomplete: 'one-time-code' });
  const either = box({ autocomplete: 'one-time-code' });
  const asked = [];
  wireCodeBoxes({ querySelectorAll: (sel) => { asked.push(sel); return [digits, either]; } });
  assert.deepEqual(asked, ['input[autocomplete="one-time-code"]'], 'every code box on the page, found by what it is');
  const typed = async (el, v) => { el.value = v; await fire(el, 'input'); return el.value; };
  assert.equal(await typed(digits, '123 456'), '123456', 'the space the app shows');
  assert.equal(await typed(digits, ' 123-456 '), '123456', 'pasted with spaces around it, or with a hyphen');
  assert.equal(await typed(digits, '1 2 3 4 5 6'), '123456');
  assert.equal(await typed(digits, '1234567'), '123456', 'a seventh digit is not kept: sent, it would count as a wrong code');
  assert.equal(await typed(digits, '12a3'), '123');
  assert.equal(await typed(either, '123 456'), '123 456', 'sent as typed: the server reads it');
  assert.equal(await typed(either, 'ab23-4567'), 'ab23-4567');
  // "Use a recovery code" turns the sign-in box into one that takes xxxx-xxxx, and back
  setRecoveryInput(digits, true);
  assert.equal(await typed(digits, 'ab23-4567'), 'ab23-4567');
  setRecoveryInput(digits, false);
  assert.equal(await typed(digits, '123 456'), '123456');
});

test('the code boxes are wired when the page starts', () => {
  assert.ok(/^wireCodeBoxes\(document\);/m.test(dash('main.js')), 'main.js wires the code boxes as it starts');
  assert.equal((dash('modules.js').match(/\bwireCodeBoxes\b/g) || []).length, 2, 'imported from account.js and handed to main.js');
});

test('a code typed with a space in a box that also takes recovery codes is sent whole (the server reads it)', async () => {
  const t = page({ replies: {
    'POST /api/account/2fa/replace/start': { ok: true, status: 200, json: { success: true, uri: 'otpauth://totp/x?secret=S', secret: 'S' } },
    'POST /api/account/2fa/replace/confirm': { ok: true, status: 200, json: { success: true, codes: [] } },
  } });
  await t.byId('acc-2fa-create').click();
  t.byId('acc-2fa-code').value = ' 123 456 ';
  await t.byId('acc-2fa-code-submit').click();
  assert.equal(JSON.parse(last(t, '/api/account/2fa/recovery').opts.body).code, '123 456');
  await t.byId('acc-2fa-replace').click();
  t.byId('acc-replace-old').value = '111 111'; t.byId('acc-replace-new').value = '222222';
  await t.byId('acc-replace-confirm').click();
  assert.deepEqual(JSON.parse(last(t, '/api/account/2fa/replace/confirm').opts.body), { code: '111 111', newCode: '222222' });
});

test('first admin setup shows the recovery codes before the dashboard', () => {
  const main = dash('main.js'), html = dash('index.html');
  assert.match(html, /id="setup-2fa-codes"/);
  const enable = main.indexOf('/api/auth/totp/user-enable');
  const show = main.indexOf('showSetupCodes(', enable);
  assert.ok(show > enable && show < main.indexOf('showDashboard();', enable), 'codes before the dashboard');
});

test('after a sign-in, the dashboard opens the view kept by "sign in again"', () => {
  const main = dash('main.js');
  assert.match(main, /takeAfterSigninView\(localStorage\)/);
});

// Replacing the authenticator ends every remembered device (the server moves the epoch): the page must not
// keep saying this one is remembered, and the avatar menu's "Forget this device" goes too
test('after Replace authenticator, "This device: remembered" is asked again and hides when the server says no', async () => {
  let remembered = true;
  const t = page({ stored: { bytes_device_trust: 'tok' }, replies: {
    'POST /api/account/device-status': () => ({ ok: true, status: 200, json: { trustedForMe: remembered } }),
    'POST /api/account/2fa/replace/start': { ok: true, status: 200, json: { success: true, uri: 'otpauth://x', secret: 'S' } },
    'POST /api/account/2fa/replace/confirm': () => { remembered = false; return { ok: true, status: 200, json: { success: true, codes: ['AAAA-BBBB'] } }; },
  } });
  await t.acc.refreshDevice();
  assert.equal(t.byId('acc-device-row').hidden, false, 'remembered before');
  await t.byId('acc-2fa-replace').click();
  t.byId('acc-replace-old').value = '111111'; t.byId('acc-replace-new').value = '222222';
  await t.byId('acc-replace-confirm').click();
  assert.equal(t.byId('acc-device-row').hidden, true, 'the row hides once the server says this device is no longer remembered');
  assert.equal(t.deviceChanges.length, 1, 'the avatar menu is told to check again');
});

// ── PR 2: a client turns 2FA on and off ──
const clientOn = { ...ME.client, twoFactor: { enabled: true, required: false, recoveryLeft: 10 } };
const shown = (t, ids) => ids.filter(id => !t.byId(id).hidden);
const TWOFA_BUTTONS = ['acc-2fa-on', 'acc-2fa-create', 'acc-2fa-new', 'acc-2fa-replace', 'acc-2fa-off'];

test('the Account page has the controls for turning 2FA on and off', () => {
  const html = dash('index.html');
  for (const id of ['acc-2fa-on', 'acc-2fa-status', 'acc-enable', 'acc-enable-qr', 'acc-enable-secret', 'acc-enable-link', 'acc-enable-code', 'acc-enable-confirm', 'acc-enable-cancel', 'acc-enable-error']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});

test('a client with 2FA off sees "Off" and only Turn on; with it on, Turn off too; an admin never Turn off', () => {
  let t = page({ me: ME.client });
  assert.match(t.byId('acc-2fa-state').textContent, /^Off/);
  assert.deepEqual(shown(t, TWOFA_BUTTONS), ['acc-2fa-on']);
  t = page({ me: clientOn });
  assert.match(t.byId('acc-2fa-state').textContent, /^On · 10 recovery codes left/);
  assert.deepEqual(shown(t, TWOFA_BUTTONS), ['acc-2fa-new', 'acc-2fa-replace', 'acc-2fa-off']);
  t = page({ me: ME.adminCodes });
  assert.equal(t.byId('acc-2fa-off').hidden, true);
  assert.equal(t.byId('acc-2fa-on').hidden, true);
});

test('when the 2FA state could not be read, the page says so and offers nothing', () => {
  const t = page({ me: { ...ME.client, twoFactor: { enabled: false, required: false, recoveryLeft: 0, unknown: true } } });
  assert.match(t.byId('acc-2fa-state').textContent, /Couldn't load your two-factor status/);
  assert.deepEqual(shown(t, TWOFA_BUTTONS), []);
});

test('turning 2FA on: the QR code and key, then a code from the app shows the recovery codes once', async () => {
  const uri = 'otpauth://totp/BytesFX:client?secret=NEWKEY';
  const codes = Array.from({ length: 10 }, () => 'EEEE-FFFF');
  const t = page({ me: ME.client, stored: { bytes_device_trust: 'tok' }, replies: {
    'POST /api/account/2fa/enable/start': { ok: true, status: 200, json: { success: true, uri, secret: 'NEWKEY' } },
    'POST /api/account/2fa/enable/confirm': (o) => JSON.parse(o.body).code === '654321'
      ? { ok: true, status: 200, json: { success: true, codes } } : { ok: false, status: 400, json: { error: 'That code is not right.' } },
    'POST /api/account/device-status': { ok: true, status: 200, json: { trustedForMe: false } },
  } });
  await t.byId('acc-2fa-on').click();
  assert.equal(t.byId('acc-enable').hidden, false);
  assert.equal(t.byId('acc-enable-qr').src, `data:qr,${uri}`);
  assert.equal(t.byId('acc-enable-secret').textContent, 'NEWKEY');
  assert.equal(t.byId('acc-enable-link').href, uri);
  t.byId('acc-enable-code').value = '111111';
  await t.byId('acc-enable-confirm').click();
  assert.match(t.byId('acc-enable-error').textContent, /not right/);
  assert.match(t.byId('acc-2fa-state').textContent, /^Off/, 'still off after a wrong code');
  t.byId('acc-enable-code').value = '654321';
  await t.byId('acc-enable-confirm').click();
  assert.equal(t.byId('acc-enable').hidden, true);
  assert.equal(t.byId('acc-codes').hidden, false);
  assert.match(t.byId('acc-2fa-state').textContent, /^On · 10 recovery codes left/);
  assert.equal(t.byId('acc-enable-secret').textContent, '', 'the key is not left on the page');
  assert.ok(last(t, '/api/account/device-status'), 'this device is asked again');
  assert.equal(t.deviceChanges.length, 1);
});

test('turning 2FA on without a recent sign-in asks to sign in again', async () => {
  const t = page({ me: ME.client, replies: { 'POST /api/account/2fa/enable/start': { ok: false, status: 403, json: { error: 'For your security, sign in again to turn on two-factor authentication.', reauth: true } } } });
  await t.byId('acc-2fa-on').click();
  assert.equal(t.byId('acc-reauth').hidden, false);
  assert.equal(t.byId('acc-enable').hidden, true);
});

test('turning 2FA off needs a code; afterwards it says so, and this browser is no longer remembered', async () => {
  const t = page({ me: clientOn, stored: { bytes_device_trust: 'tok' }, replies: {
    'POST /api/account/2fa/disable': (o) => JSON.parse(o.body).code === '123456'
      ? { ok: true, status: 200, json: { success: true } } : { ok: false, status: 401, json: { error: 'That code is not right.' } },
  } });
  await t.byId('acc-2fa-off').click();
  assert.equal(t.byId('acc-2fa-code-form').hidden, false);
  t.byId('acc-2fa-code').value = '000000';
  await t.byId('acc-2fa-code-submit').click();
  assert.match(t.byId('acc-2fa-error').textContent, /not right/);
  assert.match(t.byId('acc-2fa-state').textContent, /^On/);
  t.byId('acc-2fa-code').value = '123456';
  await t.byId('acc-2fa-code-submit').click();
  assert.deepEqual(JSON.parse(last(t, '/api/account/2fa/disable').opts.body), { code: '123456' });
  assert.match(t.byId('acc-2fa-state').textContent, /^Off/);
  assert.equal(t.byId('acc-2fa-status').textContent, 'Two-factor auth is off.');
  assert.deepEqual(shown(t, TWOFA_BUTTONS), ['acc-2fa-on']);
  assert.equal(t.p.localStorage.getItem('bytes_device_trust'), null);
  assert.equal(t.byId('acc-device-row').hidden, true);
  assert.equal(t.deviceChanges.length, 1);
});

test('the same code box still makes new recovery codes (it is not stuck turning 2FA off)', async () => {
  const t = page({ me: clientOn, replies: { 'POST /api/account/2fa/recovery': { ok: true, status: 200, json: { success: true, codes: ['AAAA-BBBB'] } } } });
  await t.byId('acc-2fa-off').click();
  await t.byId('acc-2fa-code-cancel').click();
  await t.byId('acc-2fa-new').click();
  t.byId('acc-2fa-code').value = '123456';
  await t.byId('acc-2fa-code-submit').click();
  assert.ok(last(t, '/api/account/2fa/recovery'));
  assert.equal(last(t, '/api/account/2fa/disable'), undefined);
});

test('pressing "Turn on" twice sends one request (a second could replace the codes shown)', async () => {
  const t = page({ me: ME.client, replies: {
    'POST /api/account/2fa/enable/start': { ok: true, status: 200, json: { success: true, uri: 'otpauth://totp/x?secret=K', secret: 'K' } },
    'POST /api/account/2fa/enable/confirm': { ok: true, status: 200, json: { success: true, codes: ['AAAA-BBBB'] } },
  } });
  await t.byId('acc-2fa-on').click();
  t.byId('acc-enable-code').value = '654321';
  await Promise.all([t.byId('acc-enable-confirm').click(), t.byId('acc-enable-confirm').click()]);
  assert.equal(t.calls.filter(c => c.url === 'API/api/account/2fa/enable/confirm').length, 1);
  assert.equal(t.byId('acc-enable-confirm').disabled, false, 'the button works again afterwards');
});

// ── Deferred minors: M2 (a page that never loaded its profile) and P7 (the code boxes) ──
const CLIENT_ON = { ...ME.client, twoFactor: { enabled: true, required: false, recoveryLeft: 5 } };
// A reply the test releases by hand, so a second press can arrive while the first is still busy
function held() {
  const waiting = [];
  const reply = () => new Promise(r => waiting.push(() => r({ ok: true, status: 200, json: { success: true, secret: 'S', uri: 'otpauth://x', codes: [] } })));
  return { reply, release: () => waiting.splice(0).forEach(f => f()) };
}
const tick = () => new Promise(r => setTimeout(r, 0));
const sentTo = (t, path) => t.calls.filter(c => c.url === 'API' + path).length;

test('M2: a name saved on a page that never loaded its profile says Saved, not "Could not save"', async () => {
  const t = page({ render: false, replies: { 'PUT /api/account/profile': { ok: true, status: 200, json: { success: true, name: 'Bea' } } } });
  t.byId('acc-name').value = 'Bea';
  await t.acc.saveName();
  assert.equal(t.byId('acc-name-error').textContent, '');
  assert.equal(t.byId('acc-name-status').textContent, 'Saved');
});

test('M2: a photo saved on a page that never loaded its profile says it was updated', async () => {
  const t = page({ render: false, replies: { 'PUT /api/account/photo': { ok: true, status: 200, json: { success: true, picture: 'https://api/api/avatar/y' } } } });
  await t.acc.uploadPhoto({ type: 'image/png', size: 1000, name: 'a.png' });
  assert.equal(t.byId('acc-photo-status').textContent, 'Photo updated');
});

test('P7: the shared code box says what it does: "Turn off" or "Get new codes"', async () => {
  const t = page({ me: CLIENT_ON });
  await t.byId('acc-2fa-off').click();
  assert.equal(t.byId('acc-2fa-code-submit').textContent, 'Turn off');
  await t.byId('acc-2fa-new').click();
  assert.equal(t.byId('acc-2fa-code-submit').textContent, 'Get new codes');
});

test('P7: Enter in the code box sends the code once, however often it is pressed while busy', async () => {
  const h = held();
  const t = page({ me: CLIENT_ON, replies: { 'POST /api/account/2fa/disable': h.reply } });
  await t.byId('acc-2fa-off').click();
  t.byId('acc-2fa-code').value = '123456';
  const presses = [fire(t.byId('acc-2fa-code'), 'keydown', { key: 'Enter' }), fire(t.byId('acc-2fa-code'), 'keydown', { key: 'Enter' })];
  await tick(); h.release(); await Promise.all(presses);
  assert.equal(sentTo(t, '/api/account/2fa/disable'), 1);
});

test('P7: the code box button pressed twice while busy sends once', async () => {
  const h = held();
  const t = page({ me: CLIENT_ON, replies: { 'POST /api/account/2fa/disable': h.reply } });
  await t.byId('acc-2fa-off').click();
  t.byId('acc-2fa-code').value = '123456';
  const presses = [t.byId('acc-2fa-code-submit').click(), t.byId('acc-2fa-code-submit').click()];
  await tick(); h.release(); await Promise.all(presses);
  assert.equal(sentTo(t, '/api/account/2fa/disable'), 1);
});

test('P7: Enter in the turn-on code sends it once', async () => {
  const h = held();
  const t = page({ me: ME.client, replies: { 'POST /api/account/2fa/enable/start': { ok: true, status: 200, json: { secret: 'S', uri: 'otpauth://x' } }, 'POST /api/account/2fa/enable/confirm': h.reply } });
  await t.byId('acc-2fa-on').click();
  t.byId('acc-enable-code').value = '123456';
  const presses = [fire(t.byId('acc-enable-code'), 'keydown', { key: 'Enter' }), fire(t.byId('acc-enable-code'), 'keydown', { key: 'Enter' })];
  await tick(); h.release(); await Promise.all(presses);
  assert.equal(sentTo(t, '/api/account/2fa/enable/confirm'), 1);
});

for (const [how, press] of [['Enter in the new code', (t) => fire(t.byId('acc-replace-new'), 'keydown', { key: 'Enter' })], ['the button', (t) => t.byId('acc-replace-confirm').click()]]) {
  test(`P7: replacing the authenticator: ${how} pressed twice while busy sends once`, async () => {
    const h = held();
    const t = page({ me: ME.admin, replies: { 'POST /api/account/2fa/replace/start': { ok: true, status: 200, json: { secret: 'S', uri: 'otpauth://x' } }, 'POST /api/account/2fa/replace/confirm': h.reply } });
    await t.byId('acc-2fa-replace').click();
    t.byId('acc-replace-old').value = '111111'; t.byId('acc-replace-new').value = '222222';
    const presses = [press(t), press(t)];
    await tick(); h.release(); await Promise.all(presses);
    assert.equal(sentTo(t, '/api/account/2fa/replace/confirm'), 1);
  });
}
