// Settings limits and branding names (first-audit items 8 and 9).
// The Company Name boxes stop at the 80 characters the server keeps, the bot name at its 40, and every
// branding control on the client's Chatbot Behavior card has a name a screen reader can read out,
// the way the Manage Clients editor already does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'public', 'dashboard', 'index.html'), 'utf8');

// The whole opening tag of the one element with this id (quotes included, so an id that is the start
// of another id, like settings-wl-color and settings-wl-color-picker, never matches the longer one)
const tagsOf = (id, text = html) => text.match(new RegExp(`<[a-z]+\\b[^>]*\\sid="${id}"[^>]*>`, 'g')) || [];
function tagOf(id) {
  const found = tagsOf(id);
  assert.equal(found.length, 1, `exactly one element has id="${id}" (found ${found.length})`);
  return found[0];
}
const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
const labelsFor = (id, text = html) => (text.match(new RegExp(`<label\\b[^>]*\\sfor="${id}"`, 'g')) || []).length;

// An attribute is a whole name after a space: data-maxlength is not maxlength, data-id is not id
test('the attribute checks read whole attribute names only', () => {
  assert.equal(attr('<input type="text" data-maxlength="80">', 'maxlength'), undefined);
  assert.equal(attr('<input type="text" maxlength="80">', 'maxlength'), '80');
  assert.equal(tagsOf('x', '<input type="text" data-id="x">').length, 0);
  assert.equal(tagsOf('x', '<input type="text" id="x">').length, 1);
  assert.equal(labelsFor('x', '<label data-for="x">'), 0);
  assert.equal(labelsFor('x', '<label class="a"\n  for="x">'), 1);
});

test('the client Company Name box stops at the 80 characters the server keeps', () => {
  assert.equal(attr(tagOf('settings-company-name'), 'maxlength'), '80');
});

test('the Website settings Company Name box stops at 80 characters too', () => {
  assert.equal(attr(tagOf('site-company-name'), 'maxlength'), '80');
});

test('the bot display name stops at the 40 characters the server keeps', () => {
  assert.equal(attr(tagOf('settings-wl-name'), 'maxlength'), '40');
});

test('the bot avatar box is a web address field', () => {
  assert.equal(attr(tagOf('settings-wl-avatar'), 'type'), 'url');
});

for (const id of ['settings-wl-name', 'settings-wl-color', 'settings-wl-avatar']) {
  test(`exactly one label names #${id}`, () => {
    tagOf(id);
    assert.equal(labelsFor(id), 1);
  });
}

test('the accent colour picker has a name', () => {
  assert.ok((attr(tagOf('settings-wl-color-picker'), 'aria-label') || '').trim());
});

test('the "Powered by" switch is named by its visible text', () => {
  assert.equal(attr(tagOf('settings-branding'), 'aria-labelledby'), 'settings-branding-label');
  tagOf('settings-branding-label');
  const text = (html.match(/\bid="settings-branding-label"[^>]*>([\s\S]*?)<\//) || [])[1] || '';
  assert.match(text, /Powered by BytesFX/);
});

test('the "Powered by" switch reads out why it may be locked', () => {
  assert.equal(attr(tagOf('settings-branding'), 'aria-describedby'), 'settings-branding-note');
  tagOf('settings-branding-note');
});

// "Bot Mode" and "AI Model" head read-only text (Bytes sets both), so they are not labels: a label with no
// control is announced as a form field that is not there
const card = html.slice(html.indexOf('id="chatbot-settings-card"'), html.indexOf('<!-- ── 3. Campaign Automation'));
test('every label on the Chatbot Behavior card belongs to a control', () => {
  const labels = card.match(/<label\b[^>]*>[\s\S]*?<\/label>/g) || [];
  assert.ok(labels.length >= 5, `the card's labels were found (${labels.length})`);
  for (const label of labels) {
    const named = /^<label\b[^>]*\sfor="[^"]+"/.test(label);
    const wraps = /<(input|select|textarea)\b/.test(label);
    assert.ok(named || wraps, `a label with no control: ${label.slice(0, 70)}`);
  }
});

test('"Bot Mode" and "AI Model" keep the look of the card\'s labels', () => {
  assert.match(card, /<p class="field-label">Bot Mode<\/p>/);
  assert.match(card, /<p class="field-label">AI Model <span\b/);
  const css = readFileSync(join(here, '..', 'public', 'dashboard', 'style.css'), 'utf8');
  assert.match(css, /\.form-group label,\r?\n\.form-group \.field-label \{/);
});
