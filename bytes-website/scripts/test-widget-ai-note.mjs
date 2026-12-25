// Clients' chat box tells visitors when AI writes the replies (EU AI Act, article 50): before the first message,
// and again whenever a reply says that the bot changed. When AI doesn't write them, it says nothing.
//
// The real widget.js runs here against a small stand-in for a page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/widget.js', import.meta.url), 'utf8');
const NOTE = "You're chatting with an AI assistant, not a person. It can make mistakes.";
const MAYBE = 'Replies here may be written by AI.';

const element = () => {
  const el = { listeners: {}, children: [], hidden: false, value: '', maxLength: 500, own: '', className: '', style: { setProperty() {}, removeProperty() {} },
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, focus() {}, blur() {}, remove() {},
    appendChild(c) { el.children.push(c); return c; },
    addEventListener(type, f) { el.listeners[type] = f; } };
  Object.defineProperty(el, 'textContent', { get: () => el.own + el.children.map(c => c.textContent).join(''), set: (v) => { el.own = String(v); el.children = []; } });
  return el;
};

// Opens the chat box for a client. `config` is the settings answer (null: it can't be loaded); `replies` are the
// answers to each message, in order.
async function open({ clientId = 'acme', config, replies = [], session = null }) {
  const byId = {};
  const get = (id) => (byId[id] ||= element());
  const body = element();
  const document = { currentScript: { getAttribute: () => clientId }, head: element(), body, createElement: element,
    createTextNode: (t) => ({ textContent: t }), getElementById: get };
  const window = { matchMedia: () => ({ matches: false }), addEventListener() {} };
  const fetch = async (url) => {
    if (String(url).includes('/public/config')) { if (!config) throw new Error('offline'); return { ok: true, json: async () => config }; }
    const r = replies.shift();
    if (!r) throw new Error('offline');
    return { ok: !r.error, status: r.error ? 502 : 200, json: async () => r };
  };
  vm.runInNewContext(source, { document, window, URL, Date, console: { error() {} }, sessionStorage: { getItem: () => session, setItem() {} }, fetch, setTimeout, clearTimeout });
  const settle = () => new Promise(r => setTimeout(r, 10));
  await settle();
  const note = get('chatbot-ai-note');
  return { note, html: body.children[0].innerHTML, shown: () => (note.hidden ? '' : note.textContent),
    async say(text) { get('chatbot-input').value = text; get('chatbot-form').listeners.submit({ preventDefault() {} }); await settle(); } };
}

test('an AI bot says so before the first message, above the messages', async () => {
  const w = await open({ config: { usesAi: true } });
  assert.equal(w.shown(), NOTE);
  const at = w.html.indexOf('id="chatbot-ai-note"');
  assert.ok(at > 0 && at < w.html.indexOf('id="chatbot-messages"'), 'the note is not above the messages');
  assert.match(w.html, /id="chatbot-input"[^>]*aria-describedby="chatbot-ai-note /, 'the text box does not name the note for screen readers');
});

test('a scripted bot shows no note', async () => {
  const w = await open({ config: { usesAi: false } });
  assert.equal(w.shown(), '');
  assert.equal(w.note.textContent, '', 'a hidden note still has words for a screen reader');
});

test('a chat carried on after a reload still says so', async () => {
  assert.equal((await open({ config: { usesAi: true }, session: 'a'.repeat(20) })).shown(), NOTE);
});

test('a client\'s own name, colour and services change nothing in the note', async () => {
  const w = await open({ config: { usesAi: true, widgetName: 'Sarah', widgetAccentColor: '#ffffff', showBranding: false, services: ['Implants', 'Whitening'] } });
  assert.equal(w.shown(), NOTE);
  assert.doesNotMatch(w.note.textContent, /BytesFX/);
  const rule = source.match(/\.chatbot-widget-container \.chatbot-ai-note\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /[^-]color:\s*#[0-9a-f]{6}/i);
  assert.match(rule, /background:\s*#[0-9a-f]{6}/i);
  assert.doesNotMatch(rule, /var\(/, 'the note takes a colour that a client or their page can change');
});

test('settings that can\'t be loaded, or come from an older server: it says that AI may write the replies', async () => {
  assert.equal((await open({ config: null })).shown(), MAYBE);
  assert.equal((await open({ config: {} })).shown(), MAYBE);
});

test('a reply settles it, either way', async () => {
  let w = await open({ config: null, replies: [{ response: 'Hi', usesAi: true }] });
  await w.say('Hello');
  assert.equal(w.shown(), NOTE);
  w = await open({ config: null, replies: [{ response: 'Hi', usesAi: false }] });
  await w.say('Hello');
  assert.equal(w.shown(), '');
});

test('the bot changes while the page is open: the note follows', async () => {
  const w = await open({ config: { usesAi: false }, replies: [{ response: 'Hi', usesAi: true }, { response: 'Hi', usesAi: false }] });
  await w.say('Hello');
  assert.equal(w.shown(), NOTE);
  await w.say('Hello again');
  assert.equal(w.shown(), '');
});

test('an answer that doesn\'t say leaves the note as it was', async () => {
  const w = await open({ config: { usesAi: true }, replies: [{ error: 'Please try again.' }, null, { response: 'Hi' }] });
  for (const text of ['One', 'Two', 'Three']) { await w.say(text); assert.equal(w.shown(), NOTE, `after "${text}"`); }
});

test('only BytesFX\'s own chat box links the BytesFX privacy policy', async () => {
  const links = (w) => w.note.children.filter(c => c.href).map(c => [c.textContent, c.href, c.target]);
  assert.deepEqual(links(await open({ clientId: 'default', config: { usesAi: true } })), [['How we use your information', 'https://web.bytesfx.com/privacy-policy.html', '_blank']]);
  assert.deepEqual(links(await open({ config: { usesAi: true } })), []);
});
