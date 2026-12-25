// Manage Clients, "AI cost": what AI cost in a month, by client and by model. These tests drive ai-costs.js against a
// fake page and a fake server, and read index.html / main.js for the wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAiCosts, formatCost } from '../public/dashboard/ai-costs.js';

const here = dirname(fileURLToPath(import.meta.url));
const dash = (f) => readFileSync(join(here, '..', 'public', 'dashboard', f), 'utf8');
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const row = (clientId, kind, model, cost, more = {}) => ({ clientId, kind, model, calls: 1, tokensIn: 10, tokensOut: 5, cost, unpriced: 0, ...more });
const DEC = { month: '2026-12', months: ['2026-12', '2026-11'], since: '2026-11-20', rows: [
  row('acme', 'chat', 'openrouter:anthropic/claude-haiku-5.5', 1.5, { calls: 1200 }), row('acme', 'lead', 'claude-haiku-5-5', 0.25), row('acme', 'email', 'gpt-6-luna', 0.25),
  row('default', 'chat', 'openrouter:anthropic/claude-haiku-5.5', 3), row('default', 'test', 'gpt-6-luna', 0.0004),
  row('', 'email', 'gpt-6-luna', 0.5), row('(deleted)', 'chat', 'gemini-3.5-flash-lite', 0.75), row('left-co', 'chat', 'gemini-3.5-flash-lite', 0.1),
] };

function page(replies) {
  const els = new Map(), calls = [];
  const byId = (id) => { if (!els.has(id)) els.set(id, { id, innerHTML: '', textContent: '', value: '', hidden: false, listeners: {}, addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }, async change(v) { this.value = v; for (const f of this.listeners.change || []) await f(); } }); return els.get(id); };
  const apiFetch = async (url) => { calls.push(url); const r = replies(url.replace('API/api/admin/ai-costs', ''), calls.length); const got = r instanceof Promise ? await r : r; if (got instanceof Error) throw got; return { ok: !got.error, status: got.error ? 500 : 200, json: async () => got }; };
  const names = { acme: 'Acme <Dental>' };
  const costs = makeAiCosts({ document: { getElementById: byId }, apiFetch, API_BASE: 'API', escapeHtml, nameOf: (id) => names[id] || '' });
  return { costs, byId, calls };
}
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const lines = (el) => el.innerHTML.split('</tr>').map(text).filter(Boolean);

test('money: cents where there are any, and a small amount is never shown as nothing', () => {
  assert.deepEqual([0, 12.345, 1, 0.256, 0.0042, 0.0004, 1234.5].map(formatCost), ['$0.00', '$12.35', '$1.00', '$0.256', '$0.004', 'under $0.001', '$1,234.50']);
});

test('the month: the total, and each client with what it was spent on, dearest first', async () => {
  const t = page(() => DEC);
  await t.costs.load();
  assert.deepEqual(t.calls, ['API/api/admin/ai-costs']);
  const tiles = text(t.byId('ac-stats').innerHTML);
  assert.match(tiles, /AI cost \$6\.35/); // 6.3504: every row, whoever it belongs to
  assert.match(tiles, /Chat replies \$5\.35/); assert.match(tiles, /Emails and proposals \$0\.750/); assert.match(tiles, /Model tests under \$0\.001/);
  const rows = lines(t.byId('ac-body'));
  assert.equal(rows.length, 5);
  assert.match(rows[0], /^BytesFX website .*\$3\.00/);
  assert.match(rows[1], /^Acme <Dental> acme 1,202 \$1\.50 \$0\.250 \$0\.250 \$0\.00 \$2\.00$/);
  assert.match(rows[2], /^Deleted clients /); assert.match(rows[3], /^Not known /); assert.match(rows[4], /^left-co /);
  assert.ok(!t.byId('ac-body').innerHTML.includes('<Dental>'), 'names are escaped');
});

test('by model, with the company a call went through', async () => {
  const t = page(() => DEC);
  await t.costs.load();
  const rows = lines(t.byId('ac-models'));
  assert.match(rows[0], /^anthropic\/claude-haiku-5\.5 through OpenRouter 1,201 \$4\.50$/);
  assert.equal(rows.length, 4);
});

test('it says that it is an estimate, since when it has counted, and what it could not price', async () => {
  const t = page(() => DEC);
  await t.costs.load();
  assert.match(t.byId('ac-msg').textContent, /Counting began on 20 November 2026\./);
  assert.doesNotMatch(t.byId('ac-msg').textContent, /no known price/);
  const u = page(() => ({ ...DEC, rows: [row('acme', 'chat', 'x', 0, { calls: 5, unpriced: 3 })] }));
  await u.costs.load();
  assert.match(u.byId('ac-msg').textContent, /3 calls have no known price, so they are not in these amounts\./);
  assert.match(lines(u.byId('ac-body'))[0], /no known price/, 'a client whose calls had no price is not shown as costing nothing');
  assert.match(dash('index.html'), /<h3 id="ac-title">AI cost<\/h3>\s*<p>[^<]*estimate/i);
});

test('another month can be chosen, and stays chosen when the page refreshes', async () => {
  const t = page((q) => (q === '?month=2026-11' ? { ...DEC, month: '2026-11', rows: [row('acme', 'chat', 'm', 9)] } : DEC));
  await t.costs.load();
  assert.match(t.byId('ac-month').innerHTML, /<option value="2026-12" selected>December 2026<\/option><option value="2026-11">November 2026<\/option>/);
  await t.byId('ac-month').change('2026-11');
  assert.match(text(t.byId('ac-stats').innerHTML), /AI cost \$9\.00/);
  await t.costs.load();
  assert.equal(t.calls.at(-1), 'API/api/admin/ai-costs?month=2026-11');
});

test('this month is in the list before anything has been counted in it', async () => {
  const t = page(() => ({ month: '2027-01', months: ['2026-12'], since: '2026-12-25', rows: [] }));
  await t.costs.load();
  assert.match(t.byId('ac-month').innerHTML, /January 2027.*December 2026/);
  await t.byId('ac-month').change('2026-12');
  assert.match(t.byId('ac-month').innerHTML, /January 2027/, 'and it can be gone back to');
  assert.match(text(t.byId('ac-body').innerHTML), /No AI calls counted in this month\./);
});

test('a slow answer for a month that is no longer chosen does not replace the one that is', async () => {
  let release; const slow = new Promise((r) => { release = r; });
  const t = page((q, n) => (n === 1 ? DEC : q === '?month=2026-11' ? slow : DEC));
  await t.costs.load();
  const first = t.byId('ac-month').change('2026-11');
  await t.byId('ac-month').change('2026-12');
  release({ ...DEC, month: '2026-11', rows: [row('acme', 'chat', 'm', 99)] }); await first;
  assert.match(text(t.byId('ac-stats').innerHTML), /AI cost \$6\.35/);
});

test('a failed load says so and shows no amounts', async () => {
  const t = page((q, n) => (n === 1 ? DEC : { error: 'Failed to load AI costs' }));
  await t.costs.load(); await t.costs.load();
  assert.match(text(t.byId('ac-body').innerHTML), /Could not load AI costs: Failed to load AI costs/);
  assert.equal(t.byId('ac-stats').innerHTML, ''); assert.equal(t.byId('ac-models').innerHTML, ''); assert.equal(t.byId('ac-msg').textContent, '');
});

test('the page has the section, and loads it with the client list', () => {
  const html = dash('index.html'), view = html.slice(html.indexOf('id="clients-view"'), html.indexOf('id="chatbot-view"'));
  for (const id of ['ac-month', 'ac-stats', 'ac-body', 'ac-models', 'ac-msg']) assert.ok(view.includes(`id="${id}"`), id);
  assert.match(dash('modules.js'), /import \{ makeAiCosts \} from '\.\/ai-costs\.js'/);
  const main = dash('main.js'), load = main.slice(main.indexOf('async function loadClients('), main.indexOf('function mcFiltered('));
  assert.match(load, /aiCosts\.load\(\)/);
});
