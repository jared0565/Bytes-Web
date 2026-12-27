// Manage Clients, deleting a client: what the page says must be what happened. A deletion that stopped half-way is not
// "Not deleted", and with no answer from the server nobody knows. The server's side is in crm-api-worker/test/clientdel.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeClientDelete, mcUnfinishedChip } from '../public/dashboard/client-delete.js';

const read = (f) => readFileSync(new URL(`../public/dashboard/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('main.js'), html = read('index.html');

// Presses the button with one answer from the server, and gives back what the page then says and does
async function press(answer) {
  const did = [], els = {};
  const el = (id) => (els[id] ||= { value: '', textContent: '', hidden: false, disabled: false, on: {}, addEventListener(t, f) { this.on[t] = f; } });
  const { mcDangerReset } = makeClientDelete({ document: { getElementById: el }, API_BASE: '', openId: () => 'acme',
    apiFetch: async (url, init) => { assert.equal(`${init.method} ${url} ${init.body}`, 'DELETE /api/admin/clients/acme {"confirm":"acme"}'); return answer(); },
    deleted: () => did.push('closed'), reload: async (keep) => { did.push(keep ? 'list, drawer open' : 'list'); } });
  mcDangerReset('acme');
  await el('mc-del-btn').on.click();
  assert.equal(did.length, 0, 'deleted before the ID was typed');
  el('mc-del-confirm').value = 'acm'; el('mc-del-confirm').on.input({ target: el('mc-del-confirm') });
  assert.equal(el('mc-del-btn').disabled, true);
  el('mc-del-confirm').value = 'acme'; el('mc-del-confirm').on.input({ target: el('mc-del-confirm') });
  assert.equal(el('mc-del-btn').disabled, false);
  await el('mc-del-btn').on.click();
  return { says: el('mc-del-msg').textContent, did: did.join(), off: el('mc-del-btn').disabled };
}
const json = (status, body) => () => new Response(JSON.stringify(body), { status });

test('a deletion that worked closes the client and loads the list again', async () => {
  assert.equal((await press(json(200, { success: true }))).did, 'closed,list');
});

test('one that was refused says that nothing was deleted, and can be tried again', async () => {
  assert.deepEqual(await press(json(502, { error: 'Could not make sure in Stripe.' })), { says: 'Not deleted: Could not make sure in Stripe.', did: '', off: false });
});

test('one that stopped half-way does not say "Not deleted", shows it in the list, and can be tried again', async () => {
  assert.deepEqual(await press(json(500, { unfinished: true, error: 'The deletion did not finish. Delete them again to finish.' })),
    { says: 'The deletion did not finish. Delete them again to finish.', did: 'list, drawer open', off: false });
});

test('with no clear answer, the page does not guess', async () => {
  for (const answer of [() => { throw new TypeError('Failed to fetch'); }, () => new Response('<html>error 1101</html>', { status: 500 })]) {
    const r = await press(answer);
    assert.equal(r.says, 'No clear answer came back, so this client may be deleted, or half deleted. If they are still in the list, delete them again.');
    assert.equal(r.did, 'list, drawer open'); assert.equal(r.off, false);
  }
});

test('the list marks a deletion that did not finish, and nobody else', () => {
  const chip = mcUnfinishedChip;
  assert.match(chip({ unfinished: true }), /Deletion not finished/);
  assert.equal(chip({ unfinished: false }), ''); assert.equal(chip({}), '');
  assert.match(read('modules.js'), /makeClientDelete, mcUnfinishedChip,\n/);
  assert.match(js, /= makeClientDelete\(\{/);
  assert.match(js, /\$\{mcPlanBadge\(c\)\}\$\{mcUnfinishedChip\(c\)\}/);
});

test('the box says what goes with a client, before it is pressed', () => {
  const box = html.slice(html.indexOf('id="mc-danger"'), html.indexOf('id="mc-del-msg"'));
  assert.match(box, /subscription is cancelled/); assert.match(box, /unpaid plan bills/); assert.match(box, /can't be used again/);
});
