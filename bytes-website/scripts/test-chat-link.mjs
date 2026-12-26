// The link in the email about a returning customer opens their chat on Chat Logs, after signing in if need be. These tests
// drive chat-link.js with stand-ins, and read main.js for the wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keepChatLink, linkedMessage, loadLinkedChat, forgetShared } from '../public/dashboard/chat-link.js';
import { keepAfterSignin, takeAfterSigninView } from '../public/dashboard/account.js';

const dash = (f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dashboard', f), 'utf8');
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const open = (href) => {
  const localStorage = store(), sessionStorage = store();
  let url = null;
  keepChatLink({ location: { href }, history: { replaceState: (a, b, u) => { url = String(u); } }, localStorage, sessionStorage });
  return { tab: sessionStorage.getItem('pendingView'), view: takeAfterSigninView(localStorage), again: takeAfterSigninView(localStorage), url };
};

test('the link is kept until the sign-in is done, used once, and leaves the address bar', () => {
  assert.deepEqual(open('https://web.bytesfx.com/dashboard/?view=chat-123'), { tab: 'chat-123', view: 'chat-123', again: null, url: 'https://web.bytesfx.com/dashboard/' });
  assert.equal(linkedMessage('chat-123'), '123');
});

test('a tab that has its own link uses up the shared copy of that link, and nothing else that waits there', () => {
  for (const [waiting, left] of [['chat-5', null], ['chat-9', 'chat-9'], ['billing-done', 'billing-done']]) { const s = store(); keepAfterSignin(s, waiting); forgetShared(s, 'chat-5'); assert.equal(takeAfterSigninView(s), left, waiting); }
  const s = store(); forgetShared(s, 'chat-5'); s.setItem('bytes_after_signin', '{'); forgetShared(s, 'chat-5');
});

test('no other address is touched, and nothing but a number is a chat', () => {
  for (const q of ['', '?view=logs', '?view=billing', '?view=chat-', '?view=chat-1x', '?view=chat-<b>', '?view=chat-1234567890123456', '?chat=5']) assert.deepEqual(open(`https://web.bytesfx.com/dashboard/${q}`), { tab: null, view: null, again: null, url: null }, q);
  for (const v of [null, undefined, 'logs', 'chat', 'chat-', 'chat-a', 'xchat-1', 'chat-1\n']) assert.equal(linkedMessage(v), null, String(v));
});

test('the chat is asked for, and a chat that is gone or a failure is said in words', async () => {
  const asked = [], reply = (r) => async (u) => { asked.push(u); if (r instanceof Error) throw r; return r; };
  const res = (status, body) => ({ ok: status === 200, status, json: async () => body });
  assert.deepEqual(await loadLinkedChat(reply(res(200, { id: 'acme:5', messages: [] })), 'API', '9'), { chat: { id: 'acme:5', messages: [] } });
  assert.equal((await loadLinkedChat(reply(res(404, {})), 'API', '9')).gone, true);
  assert.ok(!(await loadLinkedChat(reply(res(500, {})), 'API', '9')).gone);
  asked.length = 1;
  assert.deepEqual(asked, ['API/api/conversations/9']);
  assert.match((await loadLinkedChat(reply(res(404, {})), 'API', '9')).note, /no longer here/);
  for (const r of [res(500, {}), new Error('offline')]) assert.match((await loadLinkedChat(reply(r), 'API', '9')).note, /could not be opened/);
});

test('main.js keeps the link before anything signs in, and opens that chat', () => {
  const main = dash('main.js');
  assert.match(dash('modules.js'), /import \{ keepChatLink, linkedMessage, loadLinkedChat, forgetShared \} from '\.\/chat-link\.js'/);
  assert.ok(main.indexOf('keepChatLink({') > 0 && main.indexOf('keepChatLink({') < main.indexOf("new URLSearchParams(window.location.search)"));
  assert.match(main, /CL\.link = linkedMessage\(requestedView\)/);
  assert.match(main, /if \(linkedMessage\(own\)\) forgetShared\(localStorage, own\);/);
  assert.match(main, /if \(auto && !CL\.link && CL\.data/, 'the minute refresh looks at a linked chat again too');
  assert.match(main, /has-thread'\);\s*thread\.querySelector\('\[data-back\]'\)\.onclick/, 'on a phone, the note has a way back to the list');
  assert.match(main, /if \(opening\) document\.getElementById\('cl-inbox'\)\.scrollIntoView\(/, 'the page goes to the chat, which is below the numbers');
  assert.match(main, /await loadLinkedChat\(apiFetch, API_BASE, link\)/);
});
