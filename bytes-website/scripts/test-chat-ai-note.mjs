// BytesFX's own chats (the homepage and the AI chatbot page) say that AI writes the replies. The note is part of the
// page; it goes only when the server says that this bot is not using AI, and comes back if that changes.
//
// The real src/chat.js runs here against a small stand-in for a page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const swap = (s, from, to) => { assert.equal(s.split(from).length, 2, `chat.js no longer has "${from}" once`); return s.replace(from, to); };
let source = read('../src/chat.js');
source = swap(source, "import PLAN_DATA from '../public/plans.json';", `const PLAN_DATA = ${read('../public/plans.json')};`);
source = swap(source, 'export function initChatbot', 'globalThis.initChatbot = initChatbot;\nfunction initChatbot');

const element = () => {
  const el = { listeners: {}, attrs: {}, children: [], hidden: false, disabled: false, value: '', className: '', textContent: '', style: { setProperty() {}, removeProperty() {} },
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute(name, v) { el.attrs[name] = v; }, focus() {}, blur() {}, remove() {}, querySelector: () => null,
    appendChild(c) { el.children.push(c); return c; },
    addEventListener(type, f) { el.listeners[type] = f; } };
  return el;
};

async function open({ config, replies = [], session = null, choices = null, ...page }) {
  const byId = {}, calls = { config: 0 };
  const absent = ['btnOpenChat', 'btnCloseChat', 'chatGo'];
  const get = (id) => (absent.includes(id) ? null : byId[id] ||= element());
  const document = { getElementById: get, createElement: element, createTextNode: (t) => ({ textContent: t }) };
  const fetch = async (url) => {
    if (String(url).includes('/public/config')) { calls.config++; if (!config) throw new Error('offline'); return { ok: true, json: async () => config }; }
    const r = replies.shift();
    if (!r) throw new Error('offline');
    return { ok: !r.error, json: async () => r };
  };
  const sandbox = { document, window: { matchMedia: () => ({ matches: false }) }, location: { origin: 'https://web.bytesfx.com', pathname: '/' }, URL, Date, Math, console: { error() {} }, sessionStorage: { getItem: () => session, setItem() {} }, fetch, setTimeout };
  vm.runInNewContext(source, sandbox);
  sandbox.initChatbot({ sessionKey: 'test', choices, ...page });
  const settle = () => new Promise(r => setTimeout(r, 10));
  await settle();
  const last = () => get('chat-messages').children.filter((m) => /bot-message/.test(m.className) && m.children.length).at(-1).children[0].children;
  return { calls, last: () => last().map((x) => x.textContent).join(''), links: () => last().filter((x) => x.href).map((x) => x.href), shown: () => !get('chatAiNote').hidden, described: () => get('chatInput').attrs['aria-describedby'],
    async say(text) { get('chatInput').value = text; get('chatForm').listeners.submit({ preventDefault() {} }); await settle(); } };
}

test('the note stays when AI writes the replies, and when the settings don\'t say or can\'t be loaded', async () => {
  for (const config of [{ usesAi: true }, {}, null]) assert.equal((await open({ config })).shown(), true, JSON.stringify(config));
});

test('a bot without AI: the note goes, and a screen reader doesn\'t read it either', async () => {
  const w = await open({ config: { usesAi: false } });
  assert.equal(w.shown(), false);
  assert.equal(w.described(), 'chatCount');
});

test('the bot changes while the page is open: the note follows', async () => {
  const w = await open({ config: { usesAi: true }, replies: [{ response: 'Hi', usesAi: false }, { response: 'Hi', usesAi: true }] });
  await w.say('One');
  assert.equal(w.shown(), false);
  await w.say('Two');
  assert.equal(w.shown(), true);
  assert.equal(w.described(), 'chatAiNote chatCount', 'the note came back and nobody was told');
});

test('an answer that doesn\'t say leaves the note as it was', async () => {
  const w = await open({ config: { usesAi: true }, replies: [{ error: 'Please try again.' }, null, { response: 'Hi' }] });
  for (const text of ['One', 'Two', 'Three']) { await w.say(text); assert.equal(w.shown(), true, `after "${text}"`); }
});

test('a page with its own questions and a chat carried on don\'t ask for the settings: the first reply settles it', async () => {
  for (const how of [{ choices: [{ label: 'What does it cost?' }] }, { session: 'a'.repeat(20) }]) {
    const w = await open({ config: { usesAi: false }, replies: [{ response: 'Hi', usesAi: false }], ...how });
    assert.equal(w.calls.config, 0);
    assert.equal(w.shown(), true);
    await w.say('Hello');
    assert.equal(w.shown(), false);
  }
});

test('a screen reader hears the note with the text box until the first message, not after every reply', async () => {
  const w = await open({ config: { usesAi: true }, replies: [{ response: 'Hi', usesAi: true }] });
  assert.equal(w.described(), undefined, 'the page says it; the script leaves it alone');
  await w.say('Hello');
  assert.equal(w.described(), 'chatCount');
});

test('the chat can\'t be reached or fails: the visitor is told so and sent to the contact form, not asked for anything', async () => {
  for (const failure of [null, { error: 'The chatbot is temporarily unavailable.' }, { response: '' }]) {
    for (const text of ['I want a quote for a website', 'How much does an app cost?', 'yes', 'Ana, ana@shop.co', 'hmm']) {
      const w = await open({ config: null, replies: [failure] });
      await w.say(text);
      assert.match(w.last(), /^The chat isn't available right now\./, text);
      assert.deepEqual(w.links(), ['https://web.bytesfx.com/#contact'], text);
      assert.doesNotMatch(w.last(), /\?|24 hours|your (name|email)/i, text);
    }
  }
});

test('after a failure the next message is sent as usual', async () => {
  const w = await open({ config: null, replies: [null, { response: 'Hi there' }] });
  await w.say('Hello');
  await w.say('Hello again');
  assert.equal(w.last(), 'Hi there');
});

test('a page with its own message for a failure shows that one', async () => {
  const w = await open({ config: null, replies: [null], unavailableMessage: 'The demo is resting.' });
  await w.say('Hello');
  assert.equal(w.last(), 'The demo is resting.');
});

test('no style hides the note', () => {
  // The homepage loads both style.css files
  for (const f of ['../src/style.css', '../src/chatbot.css', '../style.css']) {
    const rules = [...read(f).matchAll(/([^{}]*\.chat-ai-note)\s*\{([^}]*)\}/g)];
    assert.ok(rules.length || f === '../style.css', `${f} has no style for the note`);
    for (const [, where, rule] of rules) assert.doesNotMatch(rule, /display:\s*none|visibility:\s*hidden|opacity:\s*0(?![.\d]*[1-9])|font-size:\s*0(?!\.)/, `${f}: ${where.trim()}`);
  }
});

test('a short screen (a phone on its side) has a layout of its own on the homepage', () => {
  const short = read('../src/style.css').match(/@media \(min-width: 769px\) and \(max-height: 480px\) \{([\s\S]*?)\n\}/)?.[1] || '';
  assert.match(short, /\.chatbot-window \{[^}]*position: fixed;[^}]*top: 8px;[^}]*bottom: 8px;[^}]*max-height: none;/);
});
