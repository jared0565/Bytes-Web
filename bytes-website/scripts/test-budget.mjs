// Budgets as visitors and owners write them: one reader (public/dashboard/budget.js) for Priority, the totals on the
// Leads board and those in Analytics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { budgetAmount, budgetCurrency, highBudget } from '../public/dashboard/budget.js';

const dash = (f) => readFileSync(new URL(`../public/dashboard/${f}`, import.meta.url), 'utf8');

const AMOUNTS = [
  // One amount
  ['£1,000', 1000], ['1000', 1000], ['5000 pounds', 5000], ['£5,000', 5000], ['£90,000', 90000], ['£1,250,000', 1250000], ['£999.99', 1000], ['£1,000.40', 1000], ['GBP1500', 1500], ['1500€', 1500], ['1500GBP', 1500],
  ['5k', 5000], ['5 K', 5000], ['1.5k', 1500], ['1,5k', 1500], ['0.5k', 500], ['£5k/month', 5000], ['10 grand', 10000], ['3 thousand', 3000], ['1.2m', 1200000], ['2 million', 2000000], ['15 hundred', 1500],
  ['1 500 euros', 1500], ['1.500 €', 1500], ['1.500,40 €', 1500], ['1\u00a0500 €', 1500], ['1\u202f500 €', 1500], ['unos 1000 euros', 1000], ['a couple of thousand', 1000], ['A grand', 1000], ['£500 to a grand', 1000], ['500 to a thousand', 1000], ['£5,000, not a million', 5000], ['0.5 thousand', 500], ['£500, under a grand', 1000],
  // More than one: the highest
  ['£800 to £1,500', 1500], ['800-1500', 1500], ['£800–£1,500', 1500], ['2-3k', 3000], ['100.000-200.000 €', 200000], ['between 500 and 900', 900], ['500 or 1000?', 1000], ['£500 now, 2k later', 2000],
  // Words that only start like a multiplier
  ['500 max', 500], ['500 maybe', 500], ['£700 monthly', 700], ['500 kr', 500], ['200 mins', 200], ['£1500pcm', 1500], ['£500pw', 500], ['1500ish', 1500], ['500max', 500],
  // Up to an amount, or under it: totals count the amount
  ['under £1,000', 1000], ['less than 1k', 1000], ['below about £1,000', 1000], ['up to £1,000', 1000], ['under a thousand', 1000],
  // An amount that was changed since is not counted, unless there is no other
  ['Up to £5,000 (changed from £500)', 5000], ['£500 (changed from £5,000)', 500], ['£500, down from 5k', 500], ['£500; earlier stated £5,000', 500], ['£500, replacing an earlier 5k', 500], ['500 pounds instead of 5k', 500], ['£900 (previously about £2,000)', 900], ['originally £5k', 5000], ['up from £500 to £900', 900], ['from £500 to £900', 900],
  // Numbers that are no money
  ['£500, call 07700 900123', 500], ['£500, call +44 7700 900123', 500], ['£500 (020 7946 0123)', 500], ['£500 by March 2027', 500], ['by 2027', 0], ['2027', 2027], ['£2,030', 2030], ['£2030', 2030], ['v2000x', 0],
  ['Not yet specified', 0], ['Not sure', 0], ['', 0],
];

test('the amount of a budget', () => {
  for (const [text, amount] of AMOUNTS) assert.equal(budgetAmount(text), amount, JSON.stringify(text));
  for (const v of [null, undefined, {}, []]) assert.equal(budgetAmount(v), 0, JSON.stringify(v));
});

test('1,000 and over is high: that puts a lead in Priority', () => {
  for (const b of ['£1,000', '5k', '£5,000', '£90,000', '£800 to £1,500', 'up to £1,000', '£500 to a grand', 'under £5,000', 'Up to £5,000 (changed from £500)']) assert.equal(highBudget(b), true, b);
  for (const b of ['£999.99', '£500', 'under £1,000', '< 1k', 'under a thousand', '£500 (changed from £5,000)', '£500, call 07700 900123', 'Not yet specified', '', null, undefined]) assert.equal(highBudget(b), false, String(b));
});

test('the currency of a budget, pounds when none is given', () => {
  for (const [text, currency] of [['£500', '£'], ['500', '£'], ['500 pounds', '£'], ['$500', '$'], ['500 USD', '$'], ['500 dollars', '$'], ['500€', '€'], ['EUR 500', '€'], ['unos 1000 euros', '€'], ['1000euros', '€'], ['', '£'], [null, '£'], ['neuron 500', '£'],
    ['Previously $5,000, now £500', '£'], ['$500 (changed from £5,000)', '$'], ['Previously $5,000, now 500', '£'], ['originally $5k', '$'], ['£500 or $700', '$'], ['£800-1500', '£'], ['800-1500 €', '€'], ['$800 to 1,500', '$'], ['a couple of thousand dollars', '$']]) assert.equal(budgetCurrency(text), currency, JSON.stringify(text));
});

test('a huge text is read quickly', () => {
  for (const t of ['1 ', '1,', '9', 'under ', '+0 ', '1.000', ' ', 'a ', 'from ', 'changed from ', 'was 1 ']) { const from = performance.now(); budgetAmount(t.repeat(2e4)); assert.ok(performance.now() - from < 800, `${t}: ${performance.now() - from}`); }
});

test('the Leads board uses this reader and keeps none of its own', () => {
  assert.match(dash('modules.js'), /import \{ budgetAmount, budgetCurrency \} from '\.\/budget\.js'/);
  assert.equal((dash('modules.js').match(/\bbudgetAmount\b/g) || []).length, 2, 'imported and handed to main.js');
  assert.equal((dash('modules.js').match(/\bbudgetCurrency\b/g) || []).length, 2, 'imported and handed to main.js');
  assert.match(dash('main.js'), /\bbudgetAmount\(/);
  assert.doesNotMatch(dash('main.js'), /function ldBudget|const ldCur\b/);
});
