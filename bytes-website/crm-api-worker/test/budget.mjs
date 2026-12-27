// Which budgets put a lead in Priority: 1,000 and over, in the words visitors use.
const { budgetAmount, highBudget } = await import('./src/deletion-mark.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, c ? '' : JSON.stringify(x));

for (const [text, amount] of [
  // One amount
  ['£1,000', 1000], ['1000', 1000], ['5000 pounds', 5000], ['£5,000', 5000], ['£90,000', 90000], ['£1,250,000', 1250000], ['£999.99', 999.99], ['£1,000.50', 1000.5], ['GBP1500', 1500], ['1500€', 1500], ['1500GBP', 1500],
  ['5k', 5000], ['5 K', 5000], ['1.5k', 1500], ['1,5k', 1500], ['0.5k', 500], ['£5k/month', 5000], ['10 grand', 10000], ['3 thousand', 3000], ['1.2m', 1200000], ['2 million', 2000000], ['15 hundred', 1500],
  ['1 500 euros', 1500], ['1.500 €', 1500], ['1.500,50 €', 1500.5], ['1\u00a0500 €', 1500], ['1\u202f500 €', 1500], ['unos 1000 euros', 1000], ['a couple of thousand', 1000], ['A grand', 1000], ['£500 to a grand', 1000], ['500 to a thousand', 1000], ['£5,000, not a million', 5000], ['0.5 thousand', 500], ['£500, under a grand', 999],
  // More than one: the highest
  ['£800 to £1,500', 1500], ['800-1500', 1500], ['£800–£1,500', 1500], ['2-3k', 3000], ['100.000-200.000 €', 200000], ['between 500 and 900', 900], ['500 or 1000?', 1000], ['£500 now, 2k later', 2000],
  // Words that only start like a multiplier
  ['500 max', 500], ['500 maybe', 500], ['£700 monthly', 700], ['500 kr', 500], ['200 mins', 200], ['£1500pcm', 1500], ['£500pw', 500], ['1500ish', 1500], ['500max', 500],
  // Less than an amount is not that amount
  ['under £1,000', 999], ['less than 1k', 999], ['below about £1,000', 999], ['up to £1,000', 1000], ['under a thousand', 999],
  // Numbers that are no money
  ['£500, call 07700 900123', 500], ['£500, call +44 7700 900123', 500], ['£500 (020 7946 0123)', 500], ['£500 by March 2027', 500], ['2027', 0], ['£2,030', 2030], ['£2030', 2030], ['v2000x', 0],
  ['Not yet specified', 0], ['Not sure', 0], ['', 0],
]) { const got = budgetAmount(text); ok(`"${text}" is ${amount}`, got === amount, got); }
for (const v of [null, undefined, {}, []]) ok(`${JSON.stringify(v)} is no budget`, budgetAmount(v) === 0 && highBudget(v) === false, budgetAmount(v));
ok('1,000 is high and less is not', highBudget('£1,000') && highBudget('5k') && !highBudget('£999.99') && !highBudget('£500') && !highBudget('under £1,000'));
{ let worst = 0; for (const s of ['1 ', '1,', '9', 'under ', '+0 ', '1.000', ' ', 'a '].map((t) => t.repeat(2e4))) { const t = performance.now(); budgetAmount(s); worst = Math.max(worst, performance.now() - t); } ok('a huge text is read quickly', worst < 800, worst); }
