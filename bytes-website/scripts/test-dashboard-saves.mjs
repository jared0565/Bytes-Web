// A settings form in the dashboard must not save before its saved values have loaded.
//
// Each of these forms posts every field it shows. If the load failed (a dropped connection, a server
// error), the fields are empty, or still hold the values of the client that was open before. A save
// at that point would replace the stored company name, bot instructions, websites and follow-up
// settings with those wrong values, and the API keeps whatever it is sent.
//
// dashboard/main.js is a browser script, not a module. The forms are modules that main.js builds from
// its own pieces, so this test imports them and builds each one from stand-ins for the page and the API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The Bot Mode notes and the sign-in link screen
import { cbModeNote, CB_MODE_NOTES, CB_MODE_NOTES_MODEL_HIDDEN } from '../public/dashboard/mode-notes.js';
import { makeSigninLink } from '../public/dashboard/signin-link.js';
// The Bytes website settings form
import { makeSiteForm } from '../public/dashboard/site-form.js';
// The client's own Chatbot page forms
import { makeClientForms } from '../public/dashboard/client-forms.js';
// The chatbot settings in the Manage Clients drawer
import { makeClientEditor } from '../public/dashboard/client-editor.js';

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dashboard', 'main.js'), 'utf8');

function element() {
  return {
    value: '', checked: false, disabled: false, hidden: false, textContent: '', innerHTML: '', href: '',
    style: {}, dataset: {}, options: [], listeners: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    addEventListener(type, f) { this.listeners[type] = f; },
    focus() {}, before() {}, setAttribute() {}, removeAttribute() {}, toggleAttribute() {},
    closest: () => null, querySelector: () => null, querySelectorAll: () => [],
  };
}

// A stand-in page and API. `fail` lists the address fragments whose GET answers 500. `scope` answers
// for every name a module asks the page for: the ones in `known`, and an empty stand-in for any other.
function standIn(extra = {}) {
  const els = new Map();
  const byId = (id) => { if (!els.has(id)) els.set(id, element()); return els.get(id); };
  const posts = [];
  // `config` is what GET /api/config answers
  const state = { fail: [], config: {} };
  const apiFetch = async (url, opts = {}) => {
    if (opts.method === 'POST') { posts.push({ url: url.replace('API', ''), body: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({ success: true }) }; }
    if (state.fail.some(f => url.includes(f))) return { ok: false, status: 500, json: async () => ({ error: 'Server error' }) };
    return { ok: true, status: 200, json: async () => (url.includes('/api/installations') ? { clientId: 'acme', allowedDomains: [] } : url.includes('/api/config') ? state.config : {}) };
  };
  const known = {
    API_BASE: 'API', apiFetch, document: { getElementById: byId, querySelectorAll: () => [], querySelector: () => null },
    modelCatalog: null, userRole: 'admin', installationData: {},
    ensureModelCatalog: async () => {}, salesFill: async () => {}, loadChatbotStatus: async () => {},
    salesCollect: () => ({ values: { bookingUrl: '', alertEmail: '' } }), servicesOf: () => [], domainListOf: () => [],
    cbMode: (m) => m || 'scripted', mcPlanName: () => 'Free', modelCostHtml: () => '',
    mcbEl: byId, ...extra,
  };
  const scope = new Proxy(known, {
    get: (t, k) => (k in t ? t[k] : k in globalThis ? globalThis[k] : (t[k] = typeof k === 'string' && /^(config|whiteLabel|saveConfig)/.test(k) ? element() : () => {})),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  return { scope, known, byId, posts, state };
}

// The module is given the page's pieces by name, as main.js gives them. MCB is the page's record of the
// client that is open: main.js holds it, and the editor fills it in.
const clientEditor = () => {
  const p = standIn({ MCB: { cid: '', plan: 'free', inTrial: false, loaded: false } });
  const out = makeClientEditor(p.scope);
  out.wireConfigSave();
  return { out, ...p };
};

test('Manage Clients: a client whose settings failed to load is not saved with the previous client\'s values', async () => {
  const p = clientEditor();
  const save = () => p.known.saveConfigBtn.listeners.click();
  // Control: a client that loaded can be saved
  await p.out.mcbLoad('acme');
  p.known.configCompanyName.value = 'Acme Dental';
  await save();
  assert.equal(p.posts.filter(x => x.url === '/api/config').length, 1, 'a loaded client is saved');
  assert.equal(p.posts[0].body.clientId, 'acme');

  // The next client fails to load: the form still shows Acme's values
  p.posts.length = 0; p.state.fail = ['/api/config'];
  await p.out.mcbLoad('other');
  assert.equal(p.known.configCompanyName.value, 'Acme Dental', 'the form still holds the previous client');
  await save();
  assert.deepEqual(p.posts, [], 'nothing is posted for a client that did not load');
});

test('Manage Clients: a failed load of the campaign settings also blocks the save', async () => {
  const p = clientEditor();
  p.state.fail = ['/api/crm-settings'];
  await p.out.mcbLoad('acme');
  await p.known.saveConfigBtn.listeners.click();
  assert.deepEqual(p.posts, [], 'campaign mode and auto-approve were never loaded, so they are not overwritten');
});

// The module is given the page's pieces by name, as main.js gives them
const clientForms = (extra = {}) => {
  const p = standIn(extra);
  const out = makeClientForms(p.scope);
  out.wireChatbotSave();
  out.wireCampaignSave();
  out.wireMailSave();
  return { out, ...p };
};

test('Chatbot settings (client): saving works after a good load', async () => {
  const p = clientForms();
  await p.out.loadChatbotView();
  await p.byId('settings-save-chatbot-btn').listeners.click();
  await p.byId('settings-save-campaign-btn').listeners.click();
  assert.deepEqual(p.posts.map(x => x.url).sort(), ['/api/config', '/api/config', '/api/crm-settings']);
});

test('Chatbot settings (client): nothing is saved when the settings did not load', async () => {
  const p = clientForms();
  p.state.fail = ['/api/config'];
  await p.out.loadChatbotView();
  await p.byId('settings-save-chatbot-btn').listeners.click();
  assert.deepEqual(p.posts, [], 'an empty company name and empty instructions are not posted');
  await p.byId('settings-save-campaign-btn').listeners.click();
  assert.deepEqual(p.posts, [], 'empty follow-up settings are not posted');
});

// An empty email form saved over a working sender stopped every email the client sends
test('Email sender (client): saving works after a good load, and not after a failed one', async () => {
  let p = clientForms();
  await p.out.loadChatbotView();
  p.byId('settings-mail-provider').value = 'resend';
  await p.byId('settings-save-mail-btn').listeners.click();
  assert.deepEqual(p.posts.map(x => [x.url, x.body.provider]), [['/api/mail-settings', 'resend']]);

  p = clientForms();
  p.state.fail = ['/api/mail-settings'];
  await p.out.loadChatbotView();
  await p.byId('settings-save-mail-btn').listeners.click();
  assert.deepEqual(p.posts, []);
  assert.match(p.byId('settings-mail-status').textContent, /^Not saved/);
});

test('Chatbot page (client): what did not load is named, and Try again clears it', async () => {
  const p = clientForms();
  p.state.fail = ['/api/mail-settings', '/api/config'];
  await p.out.loadChatbotView();
  assert.equal(p.byId('cb-load-error').hidden, false);
  assert.match(p.byId('cb-load-error-text').textContent, /^Couldn't load your chatbot settings and your email sender\. /);
  p.state.fail = [];
  await p.out.loadChatbotView();
  assert.equal(p.byId('cb-load-error').hidden, true);
  // The first request failing means none of it is known
  const q = clientForms();
  q.state.fail = ['/api/installations'];
  await q.out.loadChatbotView();
  assert.equal(q.out.isLoaded('websites'), false);
  assert.match(q.byId('cb-load-error-text').textContent, /your websites and plan, your chatbot settings, your campaign settings and your email sender/);
});

// Leaving the page and coming back loads it again, which used to replace what was typed and not saved
test('Chatbot page (client): unsaved changes are still there after leaving the page and coming back', async () => {
  const filled = [];
  const p = clientForms({
    populateChatbotSettings: () => filled.push('chatbot'), populateCampaignSettings: () => filled.push('campaign'),
    populateMailSettings: () => filled.push('mail'), salesFill: async () => { filled.push('sales'); },
  });
  const dirty = (card, on) => { p.byId(card).classList.contains = () => on; };
  // Typed before anything had loaded: the saved values must still be shown, or a save would wipe them
  dirty('chatbot-settings-card', true);
  await p.out.loadChatbotView();
  assert.deepEqual(filled.sort(), ['campaign', 'chatbot', 'mail', 'sales']);
  for (const [card, kept] of [['chatbot-settings-card', ['chatbot']], ['cb-campaigns', ['campaign', 'sales']], ['cb-email', ['mail']]]) {
    for (const c of ['chatbot-settings-card', 'cb-campaigns', 'cb-email']) dirty(c, c === card);
    filled.length = 0;
    await p.out.loadChatbotView();
    assert.deepEqual(filled.sort(), ['campaign', 'chatbot', 'mail', 'sales'].filter(x => !kept.includes(x)), card);
  }
});

// The campaigns card is filled by two requests and has one "Unsaved changes" mark
for (const [failed, filledNow] of [['/api/config', 'sales'], ['/api/crm-settings', 'campaign']]) {
  test(`Campaign settings (client): Try again after ${failed} failed keeps the changes made in the other half, and their mark`, async () => {
    const filled = [];
    let marked = false;
    const p = clientForms({
      populateCampaignSettings: () => { filled.push('campaign'); marked = false; }, // as the page's own does
      salesFill: async () => { filled.push('sales'); },
    });
    p.byId('cb-campaigns').classList = { contains: () => marked, add: () => { marked = true; }, remove: () => { marked = false; } };
    p.state.fail = [failed];
    await p.out.loadChatbotView();
    filled.length = 0; marked = true; p.state.fail = [];
    await p.out.loadChatbotView();
    await new Promise(r => setTimeout(r));
    assert.deepEqual(filled, [filledNow]);
    assert.equal(marked, true);
  });
}

// The save is merged into what is stored, so a field left out keeps its old value. A custom branding
// field the owner empties must be sent empty, or the old name, colour or avatar stays on the widget
// while the page says it saved.
test('Chatbot settings (client): an emptied custom branding field is saved empty', async () => {
  const p = clientForms();
  await p.out.loadChatbotView();
  p.byId('settings-wl-section').style.display = 'block'; // shown on Business and Enterprise
  p.byId('settings-wl-name').value = '';
  p.byId('settings-wl-color').value = '';
  p.byId('settings-wl-avatar').value = '';
  await p.byId('settings-save-chatbot-btn').listeners.click();
  const sent = p.posts.find(x => x.url === '/api/config').body.settings;
  assert.deepEqual([sent.widgetName, sent.widgetAccentColor, sent.widgetAvatar], ['', '', '']);
});

test('Chatbot settings (client): custom branding is not sent when the plan does not show it', async () => {
  const p = clientForms();
  await p.out.loadChatbotView();
  p.byId('settings-wl-section').style.display = 'none';
  await p.byId('settings-save-chatbot-btn').listeners.click();
  const sent = p.posts.find(x => x.url === '/api/config').body.settings;
  assert.ok(!('widgetName' in sent) && !('widgetAccentColor' in sent) && !('widgetAvatar' in sent));
});

// The company name in the sidebar comes from the signed-in account. A save that changes it reads it again.
test('Chatbot settings (client): a save that worked tells the page, and one that failed does not', async () => {
  let told = 0;
  const p = clientForms({ chatbotSaved: () => { told++; } });
  await p.out.loadChatbotView();
  await p.byId('settings-save-chatbot-btn').listeners.click();
  assert.equal(told, 1);
  let toldAfterBadLoad = 0;
  const q = clientForms({ chatbotSaved: () => { toldAfterBadLoad++; } });
  q.state.fail = ['/api/config'];
  await q.out.loadChatbotView();
  await q.byId('settings-save-chatbot-btn').listeners.click();
  assert.equal(toldAfterBadLoad, 0, 'a save that never ran does not reload the account');
});

test('the page reloads the account after a chatbot save, so the sidebar shows the new company name', () => {
  assert.match(source, /^    chatbotSaved: \(\) => loadUserProfile\(\),\r?$/m);
});

// Profile Settings scrolls to the Chatbot Behavior card. The page above it is still loading at that point
// and pushes it down, so the scroll waits for the load (or 3 seconds, whichever is first).
test('Profile Settings scrolls to the card once the Chatbot page has loaded', () => {
  const start = source.indexOf('async function openChatbotSettings()');
  assert.ok(start > 0, 'openChatbotSettings waits for something');
  const body = source.slice(start, source.indexOf('\n}', start));
  const wait = body.indexOf('await Promise.race([chatbotViewLoad');
  assert.ok(wait > 0, 'it waits for the Chatbot page load');
  assert.ok(wait < body.indexOf('scrollIntoView'), 'before it scrolls');
});

// The Dark Mode item is a switch: pressed while the dark theme is on, on load as well as after a click
test('the Dark Mode item says whether dark mode is on, from the moment the page loads', () => {
  assert.match(source, /^function syncDarkModeBtn\(\) \{\r?$/m);
  assert.match(source, /btn\.setAttribute\('aria-pressed', String\(dark\)\);/);
  const listener = source.indexOf("getElementById('dd-dark-mode').addEventListener('click'");
  assert.ok(listener > 0);
  // A click goes through setDarkMode (shared with the Account page's theme switch), which updates it
  assert.match(source.slice(listener, source.indexOf('});', listener)), /(syncDarkModeBtn|setDarkMode)\(/, 'a click updates it');
  const setter = source.indexOf('function setDarkMode(dark) {');
  assert.ok(setter > 0 && /syncDarkModeBtn\(\);/.test(source.slice(setter, source.indexOf('\n}', setter))), 'setDarkMode updates it');
  assert.match(source, /^syncDarkModeBtn\(\);\r?$/m, 'and so does the page load');
});

test('Campaign settings (client): nothing is saved when the campaign settings did not load', async () => {
  const p = clientForms();
  p.state.fail = ['/api/crm-settings'];
  await p.out.loadChatbotView();
  await p.byId('settings-save-campaign-btn').listeners.click();
  assert.deepEqual(p.posts, []);
});

// The module is given the page's pieces by name, as main.js gives them
const siteForm = () => {
  const p = standIn();
  const out = makeSiteForm(p.scope);
  out.wireSiteSave();
  return { out, ...p };
};

test('Bytes website settings: saving works after a good load, and not after a failed one', async () => {
  let p = siteForm();
  await p.out.loadSiteSettings();
  await p.byId('site-save-btn').listeners.click();
  assert.deepEqual(p.posts.map(x => x.url), ['/api/site-settings'], 'a loaded form is saved');

  p = siteForm();
  p.state.fail = ['/api/site-settings'];
  await p.out.loadSiteSettings();
  await p.byId('site-save-btn').listeners.click();
  assert.deepEqual(p.posts, [], 'an empty website form is not posted');
});

test('Bytes website settings: unsaved changes are still there after leaving the page and coming back', async () => {
  const p = siteForm();
  let dirty = true;
  p.byId('site-card').classList = { contains: () => dirty, add() {}, remove() { dirty = false; } };
  // Typed before anything had loaded: the saved values must be shown, or a save would wipe them
  p.byId('site-prompt').value = 'Half typed';
  await p.out.loadSiteSettings();
  assert.equal(p.byId('site-prompt').value, '');
  p.byId('site-prompt').value = 'My new prompt'; dirty = true;
  await p.out.loadSiteSettings();
  assert.equal(p.byId('site-prompt').value, 'My new prompt');
  assert.equal(dirty, true);
  assert.equal(p.byId('site-status').textContent, '');
  dirty = false;
  await p.out.loadSiteSettings();
  assert.equal(p.byId('site-prompt').value, '', 'with nothing unsaved it loads again as before');
});

test('Bytes website settings: only a save clears "Unsaved changes", not every message with "saved" in it', () => {
  const rule = source.match(/const SITE_SAVED = (\/.*\/);/);
  assert.ok(rule, 'main.js names the rule');
  const re = new RegExp(rule[1].slice(1, -1));
  for (const t of ['Website settings saved.']) assert.ok(re.test(t), t);
  for (const t of ['The website settings have not loaded, so nothing was saved. Reload the page and try again.', 'Save failed: HTTP 500', 'Saving…']) assert.ok(!re.test(t), t);
});

// "Show the AI model to this client" is per client and off unless an admin turns it on for that client
test('Manage Clients: the "show the AI model" switch is off by default and saved as showModel', async () => {
  const p = clientEditor();
  const save = () => p.known.saveConfigBtn.listeners.click();
  await p.out.mcbLoad('acme');
  assert.equal(p.byId('config-show-model').checked, false, 'a client with no setting is not shown the model');
  await save();
  assert.equal(p.posts[0].body.settings.showModel, false, 'saved off');
  assert.ok(!('hideModel' in p.posts[0].body.settings), 'the old setting is not sent');
  p.posts.length = 0;
  p.byId('config-show-model').checked = true;
  await save();
  assert.equal(p.posts[0].body.settings.showModel, true, 'switched on for this client');
});

test('Manage Clients: the old "not hidden" setting does not switch the model on', async () => {
  const p = clientEditor();
  // Every Manage Clients save before this change stored hideModel: false, whether or not anyone chose it
  p.state.config = { hideModel: false };
  await p.out.mcbLoad('acme');
  assert.equal(p.byId('config-show-model').checked, false);
  // Control: a client an admin has switched on shows as on
  p.state.config = { showModel: true };
  await p.out.mcbLoad('acme');
  assert.equal(p.byId('config-show-model').checked, true);
});

// With the model off, the client's Chatbot page does not load the model list: it would put every
// model's name, the platform's default model and the prices in the page and the network panel
test('Chatbot page (client): the model list is loaded only when the model is shown to the client', async () => {
  let loads = 0;
  const p = clientForms({ loadModelCatalog: () => { loads++; } });
  p.state.config = { companyName: 'Acme' };
  await p.out.loadChatbotView();
  assert.equal(loads, 0, 'the model is off: no model list');
  // Control: switched on for this client, the list loads
  p.state.config = { companyName: 'Acme', modelShown: true, llmModel: 'gpt-6-luna' };
  await p.out.loadChatbotView();
  assert.equal(loads, 1, 'the model is on: the list loads');
});

// With the model hidden, the client's page has no "AI Model" group, so the Bot Mode note must not point at one.
test('Bot Mode note: a client whose model is hidden is not told about "the AI model below"', () => {
  // Control: a client who sees the model keeps the wording that points at it
  assert.match(cbModeNote('ai', false), /written by the AI model below/);
  assert.match(cbModeNote('scripted', false), /The AI model below is not used\./);
  for (const mode of ['scripted', 'ai', 'ai_plus']) {
    assert.ok(cbModeNote(mode, true), `${mode} has a note`);
    assert.doesNotMatch(cbModeNote(mode, true), /below/, `${mode}: nothing on the page is "below"`);
  }
  assert.match(cbModeNote('ai', true), /^Replies are written by an AI model\. /);
  assert.match(cbModeNote('ai_plus', true), /5,000 messages a day/);
  // A plan does not give a bot a premium model (an admin chooses it), so a client is not told it does
  for (const mode of ['scripted', 'ai', 'ai_plus']) assert.doesNotMatch(cbModeNote(mode, true), /premium/i, `${mode}: no premium models promised`);
  assert.equal(cbModeNote('nonsense', true), '');
});

// The sign-in screen's "Email me a sign-in link": what happened is told in a notice in the middle of
// the screen, not in a small line under the form that is easy to miss. A browser that cannot show
// the notice still gets the line.
function signinForm({ reply, dialogs = true }) {
  const calls = [];
  const fetch = async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return reply(); };
  const loginError = element();
  const els = new Map();
  const byId = (id) => {
    if (!els.has(id)) {
      const el = element();
      if (id === 'link-sent' && dialogs) Object.assign(el, { open: false, showModal() { this.open = true; }, close() { this.open = false; } });
      els.set(id, el);
    }
    return els.get(id);
  };
  const screen = makeSigninLink({ document: { getElementById: byId }, window: {}, fetch, setTimeout: () => {}, API_BASE: 'API', loginError, loginNonce: () => 'n' });
  screen.wireLoginNotice();
  screen.wireSigninLinkForm();
  const submit = async (email) => { byId('email-signin-input').value = email; await byId('email-signin-form').listeners.submit({ preventDefault() {} }); };
  return { byId, loginError, calls, submit };
}
const answer = (status, body) => () => ({ ok: status < 400, status, json: async () => body });

test('Sign-in link: "sent" is told in the "Check your email" notice, not in the line under the form', async () => {
  const f = signinForm({ reply: answer(200, { success: true }) });
  await f.submit('owner@example.com');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.email, 'owner@example.com');
  assert.equal(f.byId('link-sent').open, true, 'the notice is open');
  assert.equal(f.byId('link-sent-title').textContent, 'Check your email');
  // The words never say whether the address has a chatbot; either way an email is on its way
  assert.equal(f.byId('link-sent-text').textContent, 'We are emailing owner@example.com. If this address has a chatbot, the email has your sign-in link (it works once and lasts 15 minutes). If not, it says what to do next. Nothing in a few minutes? Look in your spam folder, and check this is the address you signed up with.');
  assert.notEqual(f.byId('email-signin-status').style.display, 'block', 'the small line stays hidden');
  assert.equal(f.byId('email-signin-btn').textContent, 'Send again');
  f.byId('link-sent-close').listeners.click();
  assert.equal(f.byId('link-sent').open, false, 'OK closes it');
});

test('Sign-in link: a refusal from the server is told in an "Email not sent" notice', async () => {
  const f = signinForm({ reply: answer(429, { error: 'Too many emails requested from this network. Please try again in an hour.' }) });
  await f.submit('owner@example.com');
  assert.equal(f.byId('link-sent').open, true);
  assert.equal(f.byId('link-sent-title').textContent, 'Email not sent');
  assert.equal(f.byId('link-sent-text').textContent, 'Too many emails requested from this network. Please try again in an hour.');
  assert.equal(f.loginError.innerText ?? '', '', 'nothing in the line under the form');
  assert.equal(f.byId('email-signin-btn').textContent, 'Email me a sign-in link');
  assert.equal(f.byId('email-signin-btn').disabled, false);
});

test('Sign-in link: no connection is told in the "Email not sent" notice', async () => {
  const f = signinForm({ reply: () => { throw new TypeError('Failed to fetch'); } });
  await f.submit('owner@example.com');
  assert.equal(f.byId('link-sent-title').textContent, 'Email not sent');
  assert.equal(f.byId('link-sent-text').textContent, 'Could not reach our servers. Check your connection and try again.');
});

test('Sign-in link: an address that is not one stays next to the field, with no notice and no request', async () => {
  const f = signinForm({ reply: answer(200, { success: true }) });
  await f.submit('not an address');
  assert.equal(f.calls.length, 0);
  assert.equal(f.byId('link-sent').open, false);
  assert.equal(f.loginError.innerText, 'Enter your email address.');
});

test('Sign-in link: a browser that cannot show the notice gets the line under the form', async () => {
  let f = signinForm({ reply: answer(200, { success: true }), dialogs: false });
  await f.submit('owner@example.com');
  assert.equal(f.byId('email-signin-status').style.display, 'block');
  assert.match(f.byId('email-signin-status').textContent, /^We are emailing owner@example\.com\. /);
  f = signinForm({ reply: answer(502, { error: 'We could not send the email just now. Please try again later.' }), dialogs: false });
  await f.submit('owner@example.com');
  assert.equal(f.loginError.innerText, 'We could not send the email just now. Please try again later.');
});

// The page opened from the link in a sign-in email. A link that does not work is told in the same
// notice in the middle of the screen, not in the small line under the sign-in options.
const EXPIRED_TITLE = 'This link has expired';
const EXPIRED_TEXT = 'Sign-in links work once and last 15 minutes. Enter your email address below and choose "Email me a sign-in link" to get a new one.';
const EXPIRED_LINE = 'This sign-in link has expired or was already used. Ask for a new one below.';
const TOKEN = '00000000-0000-4000-8000-000000000000';
function openedLink({ check, signin = answer(200, { success: true, sessionGrant: 'g' }), dialogs = true, localStorage, showVerify }) {
  const calls = [], bodies = [];
  const fetch = async (url, opts = {}) => { calls.push(url); bodies.push(opts.body ? JSON.parse(opts.body) : null); return (url.endsWith('/api/email-link/check') ? check : signin)(); };
  const loginError = element();
  const els = new Map();
  const byId = (id) => {
    if (!els.has(id)) {
      const el = element();
      if (id === 'link-sent' && dialogs) Object.assign(el, { open: false, showModal() { this.open = true; }, close() { this.open = false; } });
      els.set(id, el);
    }
    return els.get(id);
  };
  const replaced = [];
  const screen = makeSigninLink({
    document: { getElementById: byId }, fetch, setTimeout: () => {}, API_BASE: 'API', loginError, loginNonce: () => 'n',
    window: { location: { pathname: '/dashboard/', replace: (u) => replaced.push(u) } },
    ...(localStorage && { localStorage }), ...(showVerify && { showVerify }),
  });
  screen.wireLoginNotice();
  const open = () => screen.showEmailSignin(TOKEN);
  const press = () => byId('email-signin-confirm').listeners.click();
  return { byId, loginError, calls, bodies, replaced, open, press };
}
const shut = () => () => { throw new TypeError('Failed to fetch'); };

test('Opened link: one that has expired or was used is told in the notice, and the sign-in options come back', async () => {
  const f = openedLink({ check: answer(404, { error: 'This link has expired or was already used.' }) });
  await f.open();
  assert.equal(f.byId('link-sent').open, true, 'the notice is open');
  assert.equal(f.byId('link-sent-title').textContent, EXPIRED_TITLE);
  assert.equal(f.byId('link-sent-text').textContent, EXPIRED_TEXT);
  assert.equal(f.loginError.innerText ?? '', '', 'nothing in the small line');
  assert.equal(f.byId('social-login-section').style.display, 'block', 'the sign-in options are back, to ask for a new link');
  assert.equal(f.byId('email-signin-section').style.display, 'none');
  f.byId('link-sent-close').listeners.click();
  assert.equal(f.byId('link-sent').open, false, 'OK closes it');
});

test('Opened link: one used up between opening and pressing "Sign in" gets the same notice', async () => {
  const f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: answer(401, { error: 'This sign-in link has expired or was already used. Ask for a new one.' }) });
  await f.open();
  assert.equal(f.byId('link-sent').open ?? false, false, 'a good link opens no notice');
  assert.equal(f.byId('email-signin-text').textContent, 'Sign in as o***@example.com.');
  await f.press();
  assert.equal(f.byId('link-sent').open, true);
  assert.equal(f.byId('link-sent-title').textContent, EXPIRED_TITLE);
  assert.equal(f.byId('link-sent-text').textContent, EXPIRED_TEXT);
  assert.equal(f.byId('social-login-section').style.display, 'block');
  assert.equal(f.replaced.length, 0, 'not signed in');
});

test('Opened link: any other refusal is told in a "Could not sign in" notice, in the server\'s words', async () => {
  const f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: answer(429, { error: 'Too many tries. Please try again later.' }) });
  await f.open();
  await f.press();
  assert.equal(f.byId('link-sent-title').textContent, 'Could not sign in');
  assert.equal(f.byId('link-sent-text').textContent, 'Too many tries. Please try again later.');
  assert.equal(f.loginError.innerText ?? '', '');
});

test('Opened link: no connection is told in a "Could not sign in" notice, on opening and on pressing', async () => {
  let f = openedLink({ check: shut() });
  await f.open();
  assert.equal(f.byId('link-sent-title').textContent, 'Could not sign in');
  assert.equal(f.byId('link-sent-text').textContent, 'Could not reach our servers. Check your connection and open the link again.');
  assert.equal(f.byId('social-login-section').style.display, 'block');
  f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: shut() });
  await f.open();
  await f.press();
  assert.equal(f.byId('link-sent-title').textContent, 'Could not sign in');
  assert.equal(f.byId('link-sent-text').textContent, 'Could not reach our servers. Check your connection and try again.');
  assert.equal(f.loginError.innerText ?? '', '');
  // The link was not used: the button comes back to try again
  assert.equal(f.byId('email-signin-confirm').disabled, false);
  assert.equal(f.byId('email-signin-confirm').textContent, 'Sign in to my dashboard');
});

test('Opened link: a good link signs in and opens no notice', async () => {
  const f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }) });
  await f.open();
  await f.press();
  assert.equal(f.byId('link-sent').open ?? false, false);
  assert.deepEqual(f.replaced, ['/dashboard/?session_grant=g']);
});

test('Opened link: a browser that cannot show the notice gets the small line, as before', async () => {
  let f = openedLink({ check: answer(404, {}), dialogs: false });
  await f.open();
  assert.equal(f.loginError.innerText, EXPIRED_LINE);
  f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: answer(429, { error: 'Too many tries. Please try again later.' }), dialogs: false });
  await f.open();
  await f.press();
  assert.equal(f.loginError.innerText, 'Too many tries. Please try again later.');
  f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: shut(), dialogs: false });
  await f.open();
  await f.press();
  assert.equal(f.loginError.innerText, 'Could not reach our servers. Check your connection and try again.');
});

// The sign-in screen's error line has a red background and border. With no message in it, it must
// not be drawn: an empty red bar sat under "New here? Start for free" from the first load.
test('Sign-in screen: the error line is not drawn while it holds no message', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dashboard', 'style.css'), 'utf8');
  assert.match(css, /^\.error\s*\{[^}]*background:/m, 'control: the error line has a background');
  assert.match(css, /^\.error:empty\s*\{\s*display:\s*none;?\s*\}/m);
  // :empty matches only an element with nothing in it, not even a space
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dashboard', 'index.html'), 'utf8');
  assert.match(html, /<p id="login-error" class="error"><\/p>/);
});

// main.js is a plain script: it gets the modules through modules.js, and keeps no copy of its own
test('the page hands the Bot Mode notes and the sign-in link screen to main.js', async () => {
  globalThis.window = {};
  await import('../public/dashboard/modules.js');
  assert.equal(globalThis.window.cbModeNote, cbModeNote);
  assert.equal(globalThis.window.CB_MODE_NOTES, CB_MODE_NOTES);
  assert.equal(globalThis.window.CB_MODE_NOTES_MODEL_HIDDEN, CB_MODE_NOTES_MODEL_HIDDEN);
  assert.equal(globalThis.window.makeSigninLink, makeSigninLink);
  delete globalThis.window;
});

test('main.js builds the sign-in link screen from the module, before the code that opens a link runs', () => {
  const made = source.search(/^const \{ showLoginNotice, wireLoginNotice, wireSigninLinkForm, showEmailSignin \} = makeSigninLink\(\{ document, window, fetch, setTimeout, API_BASE, loginError, loginNonce, localStorage, showVerify: show2faVerify \}\);\r?$/m);
  assert.ok(made !== -1, 'main.js does not build the screen from makeSigninLink');
  assert.ok(made < source.indexOf('showEmailSignin(emailSignin)'), 'the screen must exist before a link is opened');
  assert.match(source, /^wireLoginNotice\(\);\r?$/m);
  assert.match(source, /^wireSigninLinkForm\(\);\r?$/m);
  for (const own of ['function showLoginNotice', 'function showEmailSignin', 'This link has expired', "getElementById('email-signin-form')", 'function cbModeNote', 'const CB_MODE_NOTES'])
    assert.ok(!source.includes(own), `main.js still has its own "${own}"`);
});

test('the page hands the website settings form to main.js, which builds it from its own pieces', async () => {
  globalThis.window = {};
  // A fresh copy: Node runs a module once, and an earlier test has already run this one
  await import('../public/dashboard/modules.js?site-form');
  assert.equal(globalThis.window.makeSiteForm, makeSiteForm);
  delete globalThis.window;
  assert.match(source, /^const siteForm = makeSiteForm\(\{\r?$/m);
  assert.match(source, /^function loadSiteSettings\(\) \{ return siteForm\.loadSiteSettings\(\); \}\r?$/m);
  assert.match(source, /^siteForm\.wireSiteSave\(\);\r?$/m);
  // The live model list is read when the form loads, not when it is built
  assert.match(source, /^    get modelCatalog\(\) \{ return modelCatalog; \},\r?$/m);
  for (const own of ['siteFormLoaded', "getElementById('site-save-btn')", 'Website settings saved.'])
    assert.ok(!source.includes(own), `main.js still has its own "${own}"`);
});

test('the page hands the client forms to main.js, which builds them from its own pieces', async () => {
  globalThis.window = {};
  // A fresh copy: Node runs a module once, and an earlier test has already run this one
  await import('../public/dashboard/modules.js?client-forms');
  assert.equal(globalThis.window.makeClientForms, makeClientForms);
  delete globalThis.window;
  assert.match(source, /^const clientForms = makeClientForms\(\{\r?$/m);
  assert.match(source, /^function loadChatbotView\(\) \{ return clientForms\.loadChatbotView\(\); \}\r?$/m);
  assert.match(source, /^clientForms\.wireChatbotSave\(\);\r?$/m);
  assert.match(source, /^clientForms\.wireCampaignSave\(\);\r?$/m);
  // The client the page is signed in as is read and replaced in main.js itself, where the rest of the page reads it
  assert.match(source, /^    get installationData\(\) \{ return installationData; \}, set installationData\(d\) \{ installationData = d; \},\r?$/m);
  for (const own of ['cbFormLoaded', 'FORM_NOT_LOADED', "getElementById('settings-save-chatbot-btn')", "getElementById('settings-save-campaign-btn')"])
    assert.ok(!source.includes(own), `main.js still has its own "${own}"`);
});

test('a load of the Chatbot page replaces the client that main.js holds', async () => {
  const p = clientForms();
  await p.out.loadChatbotView();
  assert.equal(p.known.installationData.clientId, 'acme');
});

test('the page hands the Manage Clients editor to main.js, which builds it from its own pieces', async () => {
  globalThis.window = {};
  // A fresh copy: Node runs a module once, and an earlier test has already run this one
  await import('../public/dashboard/modules.js?client-editor');
  assert.equal(globalThis.window.makeClientEditor, makeClientEditor);
  delete globalThis.window;
  assert.match(source, /^const clientEditor = makeClientEditor\(\{\r?$/m);
  assert.match(source, /^function mcbLoad\(cid\) \{ return clientEditor\.mcbLoad\(cid\); \}\r?$/m);
  assert.match(source, /^clientEditor\.wireConfigSave\(\);\r?$/m);
  // The live model list and the "testing the model" line are read when they are used, not when the editor is built
  assert.match(source, /^    get modelCatalog\(\) \{ return modelCatalog; \}, get MODEL_TEST_STATUS\(\) \{ return MODEL_TEST_STATUS; \},\r?$/m);
  for (const own of ['saveConfigBtn.addEventListener', 'Chatbot settings saved.', 'another client was opened meanwhile'])
    assert.ok(!source.includes(own), `main.js still has its own "${own}"`);
});

test('a load in Manage Clients fills in the open client that main.js holds', async () => {
  const p = clientEditor();
  await p.out.mcbLoad('acme');
  assert.deepEqual({ cid: p.known.MCB.cid, loaded: p.known.MCB.loaded }, { cid: 'acme', loaded: true });
  p.state.fail = ['/api/config'];
  await p.out.mcbLoad('other');
  assert.deepEqual({ cid: p.known.MCB.cid, loaded: p.known.MCB.loaded }, { cid: 'other', loaded: false });
});

// The model list names the platform's default chat model, the model of every client with no model of its
// own, so it is not public: the dashboard asks crm-api for it with the user's sign-in
test('the dashboard reads the model list from crm-api with the sign-in, not from a public address', () => {
  assert.ok(!source.includes('/public/models'), 'main.js still asks the public address');
  assert.match(source, /await apiFetch\(`\$\{API_BASE\}\/api\/models`\)/);
});

// The Default models card posts all four choices. If the model list did not load, its pickers hold only
// "Loading…" (an empty value), and saving them would put every bot and email back on the built-in models.
test('Default models: nothing is saved while the model list has not loaded', () => {
  const start = source.indexOf("PM('pm-save-btn')?.addEventListener('click'");
  assert.ok(start > 0, 'the Default models save button is wired in main.js');
  const handler = source.slice(start, source.indexOf("apiFetch(`${API_BASE}/api/admin/models`, { method: 'POST'", start));
  assert.match(handler, /Object\.values\(PM_SELECTS\)\.some\(id => !PM\(id\)\.dataset\.filled\)/, 'the save checks that every picker was filled from the list');
  assert.match(handler, /return;/, 'and stops before posting');
});

// ── PR 2: with 2FA on, an emailed link leads to the code screen ──
const linkStore = (v) => ({ getItem: (k) => (k === 'bytes_device_trust' ? v : null) });
test('Opened link: "Sign in" sends this browser\'s remembered-device token, so a remembered device skips the code', async () => {
  const f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), localStorage: linkStore(TOKEN) });
  await f.open(); await f.press();
  assert.equal(f.bodies.at(-1).trustToken, TOKEN);
  assert.equal(f.replaced.length, 1, 'a grant still signs in');
});

test('Opened link: with 2FA on, the reply leads to the code screen, not to "expired"', async () => {
  const opened = [];
  const f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: answer(200, { success: true, step: 'verify-2fa', pid: 'p-1' }), showVerify: (pid) => opened.push(pid) });
  await f.open(); await f.press();
  assert.deepEqual(opened, ['p-1']);
  assert.equal(f.byId('link-sent').open, false, 'no "expired" notice');
  assert.equal(f.replaced.length, 0, 'no grant to redeem');
  assert.equal(f.byId('email-signin-section').style.display, 'none');
});

test('Opened link: a page with no stored token still says "expired" on a used link, and a reply with nothing in it is "expired"', async () => {
  let f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: answer(401, { error: 'x' }) });
  await f.open(); await f.press();
  assert.equal(f.byId('link-sent-title').textContent, EXPIRED_TITLE);
  assert.equal(f.bodies.at(-1).trustToken, '');
  f = openedLink({ check: answer(200, { kind: 'signin', email: 'o***@example.com' }), signin: answer(200, {}) });
  await f.open(); await f.press();
  assert.equal(f.byId('link-sent-title').textContent, EXPIRED_TITLE);
});

test('the code screen hides the emailed-link section too when it opens', () => {
  const at = source.indexOf('function show2faVerify(pid) {');
  assert.ok(at > 0);
  assert.match(source.slice(at, at + 400), /getElementById\('email-signin-section'\)/);
});

// The "Powered by" switch may be locked by the plan. It stays clickable (the click opens the upgrade prompt), so
// it carries aria-disabled, and that must read "true" or "false": toggleAttribute left the empty value, which
// tells a screen reader the switch is not disabled
test('the "Powered by" switch says whether it is locked, as true or false', () => {
  assert.match(source, /brandingEl\.setAttribute\('aria-disabled', String\(locked\)\);/);
  assert.doesNotMatch(source, /toggleAttribute\('aria-disabled'/);
});
