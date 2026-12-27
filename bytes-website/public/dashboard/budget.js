// Budgets as people write them ("£800 to £1,500", "5k", "1.500 €", "10 grand"), read as amounts. One reader for all of
// it, so nothing can disagree: Priority (both workers import this file), the totals in Analytics (crm-api) and the
// totals and sorting on the Leads board (main.js, handed over by modules.js).

// A k or an m counts only as a word of its own: "500 max" is 500
const TIMES = { hundred: 100, k: 1e3, thousand: 1e3, grand: 1e3, mil: 1e3, m: 1e6, million: 1e6 };
const LESS = '(\\b(?:under|below|less than) |< ?)?(?:about |around )?', MONEY = '£|\\$|€|gbp|eur|usd';
const NUMBER = `${LESS}(?:(${MONEY}) ?|(?<![a-z\\d]|\\d[.,]))(\\d{1,3}(?:[,. ]\\d{3})+(?!\\d)|\\d+)(?:[.,](\\d{1,2})(?!\\d))?(?: ?(${Object.keys(TIMES).join('|')})\\b)?( ?(?:${MONEY}|pounds?|euros?|dollars?))?`;
const AMOUNT = new RegExp(NUMBER, 'g');
const IN_WORDS = new RegExp(`${LESS}(?:an? )?(?<!\\d ?)\\b(?:thousands?|grand|mil|million)\\b`); // "a couple of thousand": that much at least
// "£500 (changed from £5,000)": the amount after these words is an old one
const OLD = new RegExp(`\\b(?:(?:changed|corrected|revised|moved|increased|raised|up|reduced|lowered|cut|down) from|instead of|rather than|previously|originally|formerly|initially|was|earlier(?: \\w+)?) (?:an? )?(?:earlier |first )?${NUMBER}`, 'g');

/** Every amount in the text; `less`: under it. A phone number or a year is no amount. @param {string} text */
const amountsIn = (text) => {
    const found = [...text.matchAll(AMOUNT)]
        .filter(([, , before, whole, , times, after]) => before || times || after || !/^20[23]\d$/.test(whole) || text.trim() === whole)
        .map(([, less, before, whole, part, times, after]) => ({ less: !!less, money: before || after || '', amount: Number(`${whole.replace(/\D/g, '')}.${part || 0}`) * (TIMES[/** @type {keyof typeof TIMES} */ (times)] || 1) }));
    const words = text.match(IN_WORDS);
    return words ? [...found, { less: !!words[1], money: '', amount: 1000 }] : found;
};
/** @param {unknown} budget */
const read = (budget) => {
    const text = String(budget ?? '').toLowerCase().replace(/\s/g, ' ').replace(/(?:\+|\b0(?:0 ?)?)[1-9](?:[ ().-]*\d){7,}/g, ' ');
    const now = text.replace(OLD, ' '), amounts = amountsIn(now);
    return amounts.length ? { text: now, amounts } : { text, amounts: amountsIn(text) };
};
const SIGNS = { usd: '$', dollar: '$', eur: '€', gbp: '£', pound: '£' };
/** The first currency in a text, as its sign. @param {string} text */
const sign = (text) => { const m = text.match(/[£$€]|(?<![a-z])(?:usd|eur|gbp|dollar|pound)/)?.[0] || ''; return SIGNS[/** @type {keyof typeof SIGNS} */ (m)] || m; };

/** The highest amount in a budget, in whole pounds, euros or dollars; 0 when there is none. @param {unknown} budget */
export const budgetAmount = (budget) => Math.round(Math.max(0, ...read(budget).amounts.map(a => a.amount)));

/** The currency of that amount: its own, or else the first one given with it ("£800-1500"), or else '£'. @param {unknown} budget */
export const budgetCurrency = (budget) => {
    const { text, amounts } = read(budget);
    const top = amounts.reduce((a, b) => (b.amount > a.amount ? b : a), { money: '', amount: 0 });
    return sign(top.money) || sign(text) || '£';
};

// A budget that puts a lead in Priority: the CRM asks when the lead is made, the chat when a budget comes later
const HIGH_BUDGET = 1000;
/** @param {unknown} budget */
export const highBudget = (budget) => read(budget).amounts.some(a => (a.less ? a.amount > HIGH_BUDGET : a.amount >= HIGH_BUDGET));
