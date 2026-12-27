// Manage Clients, deleting a client: what the page says must be what happened. A deletion that stopped half-way is not
// "Not deleted", and with no answer from the server nobody knows. The server's side is in crm-api-worker/test/clientdel.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../public/dashboard/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('main.js'), html = read('index.html');
const from = js.indexOf('// ─── Manage Clients: delete a client'), code = js.slice(from, js.indexOf('// ─── Manage Clients: emails that have signed up before', from));

// Presses the button with one answer from the server, and gives back what the page then says and does
async function press(answer) {
  const did = [], els = {};
  const el = (id) => (els[id] ||= { value: '', textContent: '', hidden: false, disabled: false, on: {}, addEventListener(t, f) { this.on[t] = f; } });
  const MC = { open: 'acme' };
  new Function('document', 'MC', 'apiFetch', 'API_BASE', 'mcbSetDirty', 'closeClientDrawer', 'loadClients', code)(
    { getElementById: el }, MC, async () => answer(), '', () => {}, () => did.push('closed'), async (keep) => { did.push(keep ? 'list, drawer open' : 'list'); });
  el('mc-del-confirm').value = 'acme';
  await el('mc-del-btn').on.click({ target: el('mc-del-btn') });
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
  const at = js.indexOf('function mcUnfinishedChip');
  assert.notEqual(at, -1, 'no mcUnfinishedChip');
  const chip = new Function(`${js.slice(at, js.indexOf('\n}', at) + 2)}; return mcUnfinishedChip;`)();
  assert.match(chip({ unfinished: true }), /Deletion not finished/);
  assert.equal(chip({ unfinished: false }), ''); assert.equal(chip({}), '');
  assert.match(js, /\$\{mcPlanBadge\(c\)\}\$\{mcUnfinishedChip\(c\)\}/);
});

test('the box says what goes with a client, before it is pressed', () => {
  const box = html.slice(html.indexOf('id="mc-danger"'), html.indexOf('id="mc-del-msg"'));
  assert.match(box, /subscription is cancelled/); assert.match(box, /unpaid plan bills/); assert.match(box, /can't be used again/);
});
