// A box that stops at its limit cuts a long paste, and ignores typing at the limit, without a sound.
// While such a box is full, a quiet line under it says what the limit is (open minors, item 9).
// These tests drive limit-notes.js against a fake page, and read index.html / modules.js / main.js for the wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wireLimitNotes, clearLimitNotes, LIMIT_NOTES } from '../public/dashboard/limit-notes.js';

const here = dirname(fileURLToPath(import.meta.url));
const dash = (f) => readFileSync(join(here, '..', 'public', 'dashboard', f), 'utf8');

function element(props = {}) {
  return {
    hidden: false, textContent: '', value: '', maxLength: -1, listeners: {}, ...props,
    addEventListener(type, f) { (this.listeners[type] ||= []).push(f); },
    fire(type) { for (const f of this.listeners[type] || []) f({ type }); },
  };
}
// A page with one box and its line, as index.html has them: the line starts hidden and empty
function page(id, maxLength) {
  const els = new Map([[id, element({ maxLength })], [`${id}-limit`, element({ hidden: true })]]);
  const doc = { getElementById: (x) => els.get(x) || null };
  wireLimitNotes(doc);
  return { box: els.get(id), note: els.get(`${id}-limit`), doc };
}
const type = (box, text) => { box.value = text; box.fire('input'); };

test('a paste that fills the box shows the limit under it', () => {
  const { box, note } = page('settings-company-name', 80);
  box.fire('focus');
  assert.equal(note.hidden, true, 'nothing shows in an empty box');
  type(box, 'x'.repeat(80));
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, 'Company names can be up to 80 characters.');
});

test('a shorter name takes the line away again', () => {
  const { box, note } = page('settings-company-name', 80);
  type(box, 'x'.repeat(80));
  assert.equal(note.hidden, false, 'shown while full');
  type(box, 'x'.repeat(79));
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, '', 'and leaves no words behind for a screen reader');
});

test('clicking into a box that is already full shows the line (typing there does nothing, and says nothing)', () => {
  const { box, note } = page('acc-name', 80);
  box.value = 'x'.repeat(80); // filled in by the page, which sends no event
  assert.equal(note.hidden, true);
  box.fire('focus');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, 'Names can be up to 80 characters.');
});

// Leaving a box starts with the press on whatever is clicked next. A line taken away at that moment moves the
// page up under the mouse, and the press misses (measured in a browser: a click on Save was lost).
test('leaving a full box keeps its line, so the page does not move under a click on Save', () => {
  const { box, note } = page('config-company-name', 80);
  type(box, 'x'.repeat(80));
  assert.equal(note.hidden, false, 'shown while full');
  box.fire('blur');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, 'Company names can be up to 80 characters.');
});

test('when the page moves on, the lines go: the boxes are about to be filled in again', () => {
  const { box, note, doc } = page('config-company-name', 80);
  type(box, 'x'.repeat(80));
  box.fire('blur');
  assert.equal(note.hidden, false, 'still shown: the box is full');
  clearLimitNotes(doc); // another client's drawer opens
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, '', 'and leaves no words behind for a screen reader');
  box.value = 'Another client'; // filled in by the page, which sends no event
  box.fire('focus');
  assert.equal(note.hidden, true, 'nothing shows under a name that fits');
});

test('after the page has moved on, a full box says its limit again when it is used', () => {
  const { box, note, doc } = page('acc-name', 80);
  type(box, 'x'.repeat(80));
  clearLimitNotes(doc);
  assert.equal(note.hidden, true);
  box.fire('focus');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, 'Names can be up to 80 characters.');
});

test('clearing leaves a page without the lines alone', () => {
  assert.doesNotThrow(() => clearLimitNotes({ getElementById: () => null }));
});

test('the number in the line is the box\'s own limit', () => {
  const { box, note } = page('settings-wl-name', 40);
  type(box, 'x'.repeat(40));
  assert.equal(note.textContent, 'Bot names can be up to 40 characters.');
});

test('a box that is not on the page, or has no limit, is left alone', () => {
  assert.doesNotThrow(() => wireLimitNotes({ getElementById: () => null }));
  const { box, note } = page('site-company-name', -1); // no maxlength: nothing is ever cut
  type(box, 'x'.repeat(500));
  assert.equal(note.hidden, true);
});

// ── The page ──
const html = dash('index.html');
test('the seven boxes that keep a name each have their line, right under them', () => {
  assert.deepEqual(LIMIT_NOTES.map(([id]) => id).sort(), ['acc-name', 'config-company-name', 'config-widget-name',
    'settings-company-name', 'settings-wl-name', 'site-company-name', 'site-mail-from-name']);
  for (const [id] of LIMIT_NOTES) {
    const box = (html.match(new RegExp(`<input\\b[^>]*\\sid="${id}"[^>]*>`, 'g')) || []);
    assert.equal(box.length, 1, `one box has id="${id}"`);
    assert.match(box[0], /\smaxlength="(80|40)"/, `#${id} has a limit`);
    const line = (html.match(new RegExp(`<p\\b[^>]*\\sid="${id}-limit"[^>]*>\\s*</p>`, 'g')) || []);
    assert.equal(line.length, 1, `#${id} has one empty line for its limit`);
    assert.match(line[0], /\srole="status"/, `#${id}-limit is read out when it appears`);
    assert.match(line[0], /\shidden[\s>]/, `#${id}-limit starts hidden`);
    // The line comes after its box, with no other form field between them
    const between = html.slice(html.indexOf(box[0]) + box[0].length, html.indexOf(line[0]));
    assert.doesNotMatch(between, /<(input|select|textarea|label)\b|class="form-group"/, `#${id}-limit sits under its own box`);
  }
});

test('the lines are wired once, when the page starts', () => {
  assert.match(dash('modules.js'), /import \{ wireLimitNotes, clearLimitNotes \} from '\.\/limit-notes\.js';/);
  assert.match(dash('modules.js'), /\bwireLimitNotes,/);
  assert.equal((dash('main.js').match(/wireLimitNotes\(document\);/g) || []).length, 1);
});

// main.js is a plain script, so its two "the page moves on" moments are read from its text: each is a
// function that starts at the left edge and ends at the first closing brace there
test('the lines are cleared when another view opens and when a client\'s drawer opens', () => {
  assert.match(dash('modules.js'), /\bclearLimitNotes,/, 'main.js is handed clearLimitNotes');
  const main = dash('main.js');
  for (const head of ['function switchView(viewName) {', 'function openClientDrawer(cid) {']) {
    const from = main.indexOf(head);
    assert.notEqual(from, -1, `main.js has ${head}`);
    const body = main.slice(from, main.indexOf('\n}', from));
    assert.match(body, /\bclearLimitNotes\(document\);/, `${head.slice(9, head.indexOf('('))} clears the lines`);
  }
});
