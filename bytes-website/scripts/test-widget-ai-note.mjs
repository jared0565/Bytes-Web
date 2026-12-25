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
  const el = { listeners: {}, attrs: {}, children: [], hidden: false, value: '', maxLength: 500, own: '', className: '', style: { setProperty() {}, removeProperty() {} },
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute(name, v) { el.attrs[name] = v; }, focus() {}, blur() {}, remove() {},
    appendChild(c) { el.children.push(c); return c; },
    addEventListener(type, f) { el.listeners[type] = f; } };
  Object.defineProperty(el, 'textContent', { get: () => el.own + el.children.map(c => c.textContent).join(''), set: (v) => { el.own = String(v); el.children = []; } });
  return el;
};

// Opens the chat box for a client. `config` is the settings answer (null: it can't be loaded); `replies` are the
// answers to each message, in order. `missing` is an element that the client's own page took away.
async function open({ clientId = 'acme', config, replies = [], session = null, missing = null, customElements }) {
  const byId = {}, sent = [];
  const get = (id) => (id === missing ? null : byId[id] ||= element());
  const body = element();
  const document = { currentScript: { getAttribute: () => clientId }, head: element(), body, createElement: element,
    createTextNode: (t) => ({ textContent: t }), getElementById: get };
  const window = { matchMedia: () => ({ matches: false }), addEventListener() {}, customElements };
  const fetch = async (url, init) => {
    if (String(url).includes('/public/config')) { if (!config) throw new Error('offline'); return { ok: true, json: async () => config }; }
    sent.push(JSON.parse(init.body));
    const r = replies.shift();
    if (!r) throw new Error('offline');
    return { ok: !r.error, status: r.error ? 502 : 200, json: async () => r };
  };
  vm.runInNewContext(source, { document, window, HTMLElement: class {}, URL, Date, console: { error() {} }, sessionStorage: { getItem: () => session, setItem() {} }, fetch, setTimeout, clearTimeout });
  const settle = () => new Promise(r => setTimeout(r, 10));
  await settle();
  const note = get('chatbot-ai-note');
  const messages = get('chatbot-messages');
  return { note, sent, html: body.children[0].innerHTML, shown: () => (note.hidden ? '' : note.textContent),
    said: () => messages.children.filter(c => c.className === 'chat-message bot-message').map(c => c.textContent), described: () => get('chatbot-input').attrs['aria-describedby'],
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
  assert.doesNotMatch(noteRule, /var\(/, 'the note takes a colour that a client or their page can change');
});

const noteRule = source.match(/\.chatbot-widget-container \.chatbot-ai-note\s*\{([^}]*)\}/)?.[1] || '';

test('the note can be seen and read', () => {
  const colour = (name) => noteRule.match(new RegExp(`(?:^|[\\s;])${name}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
  const light = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [a, b] = [light(colour('color')), light(colour('background'))].sort((x, y) => y - x);
  assert.ok((a + 0.05) / (b + 0.05) >= 7, 'the words are too close to the colour behind them');
  // Said out loud, so a style that a client's page sets on everything of this kind doesn't reach the note
  for (const set of ['display: block', 'visibility: visible', 'opacity: 1', 'white-space: normal']) assert.ok(noteRule.includes(`${set};`), `the note's style does not say "${set}"`);
});

test('no rule of ours hides or squashes the note, on any screen', () => {
  const rules = [...source.matchAll(/\.chatbot-ai-note\s*\{([^}]*)\}/g)].map(m => m[1]);
  assert.ok(rules.length >= 2);
  for (const rule of rules) assert.doesNotMatch(rule, /display:\s*none|visibility:\s*hidden|opacity:\s*0|font-size:\s*0(?!\.)|(?:^|[\s;-])height:\s*0/, rule);
});

test('a client\'s page that styles or tidies up its own <p> or <div> tags leaves the note alone', async () => {
  const w = await open({ config: { usesAi: false } });
  assert.match(w.html, /<bfx-ai-note [^>]*id="chatbot-ai-note"[^>]*><\/bfx-ai-note>/, 'the note has a tag that client pages use, so their page-wide styles and tidy-ups reach it');
  assert.match(noteRule, /direction: ltr;/, 'on a right-to-left page the full stop jumps to the wrong end');
});

test('the note\'s own tag is known to the browser, so a page that hides unknown tags doesn\'t hide it', async () => {
  const known = {};
  await open({ config: { usesAi: true }, customElements: { get: (n) => known[n], define: (n, c) => { known[n] = c; } } });
  assert.deepEqual(Object.keys(known), ['bfx-ai-note']);
  // A page that already has a tag of that name (or two of our scripts) must not stop the chat
  const again = await open({ config: { usesAi: true }, customElements: { get: () => class {}, define() { throw new Error('already defined'); } } });
  assert.equal(again.shown(), NOTE);
});

test('a note that went missing never costs a reply', async () => {
  const w = await open({ config: { usesAi: false }, missing: 'chatbot-ai-note', replies: [{ response: 'What is your name?', sessionId: 'b'.repeat(20), usesAi: false }, { response: 'And your email?', usesAi: false }] });
  await w.say('Hello');
  await w.say('Ana');
  assert.deepEqual(w.said(), ['What is your name?', 'And your email?']);
  assert.equal(w.sent[1].sessionId, 'b'.repeat(20), 'the second message starts a new chat');
});

test('a screen reader hears the note with the text box once, and again only when it changes', async () => {
  const w = await open({ config: { usesAi: true }, replies: [{ response: 'Hi', usesAi: true }, { response: 'Hi', usesAi: false }, { response: 'Hi', usesAi: true }] });
  assert.match(w.html, /aria-describedby="chatbot-ai-note chatbot-count"/);
  await w.say('One');
  assert.equal(w.described(), 'chatbot-count');
  await w.say('Two');
  assert.equal(w.described(), 'chatbot-count', 'an empty note is read out');
  await w.say('Three');
  assert.equal(w.described(), 'chatbot-ai-note chatbot-count', 'the note came back and nobody was told');
});

test('a closed chat leaves the page under it free to click', () => {
  const rule = (name) => source.match(new RegExp(`\\n        \\.${name} \\{([^}]*)\\}`))?.[1] || '';
  // The closed box is see-through but still takes up its space
  assert.match(rule('chatbot-widget-container'), /pointer-events: none;/);
  for (const part of ['chatbot-launcher', 'chatbot-window']) assert.match(rule(part), /pointer-events: auto;/, part);
  assert.match(rule('chatbot-window\\.hidden'), /pointer-events: none !important;/);
  assert.match(rule('chatbot-launcher::before'), /pointer-events: none;/, 'the launcher\'s ring takes clicks around it');
});

test('the box never grows past the top of the screen, where the × would be out of reach', () => {
  assert.match(source, /max-height: min\(85vh, calc\(100vh - 88px - 2rem\)\);/);
});

test('a short screen (a phone on its side, a zoomed page) has a layout of its own', () => {
  const short = source.match(/@media \(min-width: 481px\) and \(max-height: 480px\) \{([\s\S]*?)\n        \}/)?.[1] || '';
  assert.match(short, /\.chatbot-widget-container \{ bottom: 8px;/);
  assert.match(short, /\.chatbot-window \{[^}]*max-height: calc\(100dvh - 18px\);[^}]*margin-bottom: 0;/);
  // Placed by the top and bottom of the page, it grows as tall as the page where a client's <body> has a transform
  assert.doesNotMatch(short, /position: fixed|top:/);
  // vh counts a phone browser's own bars, so the × would go off the top. A browser without dvh keeps the usual limit
  assert.doesNotMatch(short.replace(/\/\*[\s\S]*?\*\//g, ''), /\dvh/);
  // Out of the way of the closing box, which would jump up as the launcher comes back under it
  assert.match(short, /\.chatbot-launcher \{ position: absolute; bottom: 0; right: 0; \}/);
  assert.match(short, /\.chatbot-window:not\(\.hidden\) \+ \.chatbot-launcher \{ display: none; \}/);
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
