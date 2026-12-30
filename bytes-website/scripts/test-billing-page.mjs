// The Plan & billing page (billing-page.js): what each client sees, and what the page does when they press.
// The server decides what a client may do (GET /api/billing, tested in crm-api-worker/test/billing.mjs); these
// tests hold the page to saying it plainly, never offering a purchase it shouldn't, and never saying that a
// payment went through before the server does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { makeBillingPage, billingHtml, stepHtml, chatLimits, lostLines, addedLines, keepBillingReturn } from '../public/dashboard/billing-page.js';
import { INFO_VERSION, PAY_NOTE, COUNTRIES, keyInfo, refusal } from '../public/dashboard/buy-step.js';
import { takeAfterSigninView, AFTER_SIGNIN_KEY } from '../public/dashboard/account.js';

const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const DATA = JSON.parse(read('plans.json'));
const END = Date.UTC(2027, 0, 22, 12);
const FREE = { show: true, selling: true, plan: 'free', inTrial: false, subscribed: false, status: '', settling: false, canBuy: true, byHand: false, manage: false, periodEnd: 0, cancelAt: 0, next: null, smaller: [] };
const PRO = { ...FREE, plan: 'pro', subscribed: true, status: 'active', canBuy: false, manage: true, periodEnd: END, smaller: [
  { plan: 'starter', lost: { websites: ['a.com', 'b<b>.com'], badge: true } },
  { plan: 'free', lost: { websites: ['a.com'], mode: 'scripted', badge: true, aiFollowUps: true, leads: { perDay: 10, contacts: 50, have: 61 } } },
] };
const html = (b, more = {}) => billingHtml({ b, data: DATA, waiting: '', contactUrl: (plan) => `https://contact/${plan || ''}`, ...more });
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const buttons = (h) => [...h.matchAll(/<button[^>]*data-act="(\w+)"(?: data-plan="(\w+)")?[^>]*>([^<]*)</g)].map(m => [m[1], m[2] || '', m[3]]);

test('a Free client sees the plans above theirs, each with its price and what it adds', () => {
  const h = html(FREE);
  assert.deepEqual(buttons(h), [['buy', 'starter', 'Upgrade to Starter'], ['buy', 'pro', 'Upgrade to Pro'], ['buy', 'business', 'Upgrade to Business']]);
  for (const p of DATA.plans.filter(p => p.price)) assert.match(text(h), new RegExp(`${p.name} \\$${p.price} a month`));
  assert.match(h, /https:\/\/contact\/enterprise/, 'Enterprise is asked for, not bought');
  assert.match(text(h), /Chatbot plan prices are in US dollars\. The price shown is the total you pay us\. We don't add VAT at the moment\. You pay each month\./);
  assert.match(text(h), /Cancel any time/);
  assert.match(text(h), /You see the key information before you pay\./);
  assert.doesNotMatch(text(h), /14 days|refund/i, 'who gets what back depends on who buys: the key information says it');
});

test('every client reads the limits of one chat and one visitor, with the numbers the chatbot goes by', () => {
  assert.equal(chatLimits(DATA), 'In each chat, a visitor can send up to 10 messages of up to 500 characters each. One visitor can send up to 30 messages a day and become up to 3 new leads an hour. People who share an internet connection can count as one visitor. These limits are the same on every plan.');
  assert.match(chatLimits({ chat: { messages: 12, messageChars: 1500, visitorMessagesPerDay: 40, visitorLeadsPerHour: 5 } }), /12 messages of up to 1,500 characters each\. One visitor can send up to 40 messages a day and become up to 5 new leads an hour/);
  for (const b of [FREE, { ...FREE, inTrial: true }, PRO, { ...FREE, plan: 'enterprise', canBuy: false, byHand: true }, { ...PRO, cancelAt: END }]) assert.equal(text(html(b)).split(chatLimits(DATA)).length, 2, JSON.stringify(b));
});

test('what a plan adds is only what the client does not have', () => {
  const plan = (id) => DATA.plans.find(p => p.id === id);
  const starter = addedLines(plan('free'), plan('starter'), DATA).join('|');
  assert.match(starter, /3 websites/); assert.match(starter, /Unlimited leads/); assert.match(starter, /follow-ups/); assert.doesNotMatch(starter, /badge/);
  const pro = addedLines(plan('starter'), plan('pro'), DATA);
  assert.equal(pro.length, 2, pro.join('|')); assert.match(pro.join(), /10 websites/); assert.match(pro.join(), /badge/);
  assert.match(addedLines(plan('pro'), plan('business'), DATA).join(), /5,000 chatbot messages a day/);
});

test('each plan says what it adds to the one before it, so nothing is listed twice', () => {
  const t = text(html(FREE));
  assert.equal(t.split('AI email follow-ups').length, 2);
  assert.match(t, /Everything in Starter, and: 10 websites No “Powered by BytesFX” badge/);
  assert.match(t, /Everything in Business, and: 50 websites Setup done with you/);
  assert.doesNotMatch(t, /Everything in Free/);
  assert.match(text(html(PRO)), /Business \$149 a month 5,000/, 'the first one is over their own plan');
});

test('that settings stay lost is said only where settings are lost', () => {
  const says = (lost) => /don't come back by themselves/.test(text(html({ ...PRO, smaller: [{ plan: 'free', lost }] })));
  assert.equal(says({ websites: ['a.com'] }), true); assert.equal(says({ badge: true }), true); assert.equal(says({ branding: true }), true);
  assert.equal(says({ mode: 'scripted', aiFollowUps: true }), false);
});

test('someone on the trial is told that they pay today and that the trial ends', () => {
  const h = html({ ...FREE, inTrial: true });
  assert.ok(buttons(h).every(([, , t]) => /and pay today$/.test(t)), JSON.stringify(buttons(h)));
  assert.match(text(h), /trial ends when you pay/);
});

test('a client whose plan BytesFX set is told so, and is offered nothing to buy', () => {
  const h = html({ ...FREE, plan: 'pro', canBuy: false, byHand: true });
  assert.deepEqual(buttons(h), []);
  assert.match(text(h), /BytesFX looks after this plan/);
  assert.match(h, /https:\/\/contact\//);
});

test('a Free client while nothing can be bought is told to contact us', () => {
  const h = html({ ...FREE, selling: false, canBuy: false });
  assert.deepEqual(buttons(h), []);
  assert.match(text(h), /can't be bought here right now/);
});

test('a subscriber sees when it renews, larger plans, and what each smaller one takes away', () => {
  const h = html(PRO), t = text(h);
  assert.match(t, /Renews on 22 January 2027/);
  assert.deepEqual(buttons(h), [['manage', '', 'Manage billing'], ['move', 'business', 'Upgrade to Business'], ['move', 'starter', 'Move to Starter'], ['move', 'free', 'Cancel my plan']]);
  assert.match(t, /You keep Pro until 22 January 2027/);
  assert.match(t, /a\.com/);
  assert.ok(h.includes('b&lt;b&gt;.com') && !h.includes('b<b>.com'), 'a website name is text, never markup');
  assert.doesNotMatch(t, /\$79/, 'what they pay may be an older price: Stripe says it');
  assert.match(t, /difference/);
});

test('what is lost is said in words, and no more than what is lost', () => {
  assert.deepEqual(lostLines({}, DATA), []);
  const all = lostLines(PRO.smaller[1].lost, DATA).join('|');
  assert.match(all, /1 website stops showing the chatbot: a\.com/);
  assert.match(all, /AI replies/); assert.match(all, /follow-ups/); assert.match(all, /badge/);
  assert.match(all, /61 leads/); assert.match(all, /kept locked for 90 days/); assert.match(all, /every new one is locked/);
  assert.doesNotMatch(all, /name, colour/);
  assert.match(lostLines({ leads: { perDay: 10, contacts: 50, have: 3 } }, DATA).join(), /10 new leads a day/);
  assert.doesNotMatch(lostLines({ leads: { perDay: 10, contacts: 50, have: 3 } }, DATA).join(), /no new leads/i);
  assert.match(lostLines({ mode: 'ai' }, DATA).join(), /2,000/);
  assert.match(lostLines({ aiOn: true }, DATA).join(), /switches to AI replies/);
  assert.match(lostLines({ branding: true }, DATA).join(), /name, colour and picture/);
  assert.match(text(html({ ...PRO, smaller: [{ plan: 'starter', lost: {} }] })), /Nothing you use now changes/);
});

test('a payment that failed: the card first, no larger plan, and they can still cancel', () => {
  const h = html({ ...PRO, status: 'past_due' });
  assert.deepEqual(buttons(h).map(b => b.slice(0, 2)), [['manage', ''], ['move', 'free']]);
  assert.match(text(h), /last payment didn't go through/);
  assert.equal(buttons(h)[0][2], 'Update card');
});

const DUE = { ...PRO, status: 'past_due', cancel: 'now' };
test('overdue, and cancelling ends the plan now: said before the button, with what it costs them', () => {
  let h = html(DUE), t = text(h);
  assert.deepEqual(buttons(h), [['manage', '', 'Update card'], ['end', '', 'Cancel my plan now']]);
  assert.match(t, /Cancelling ends your Pro plan now, not at the end of the month\./);
  assert.match(t, /You won't owe the plan fee for this month\. This can't be undone\. You can buy a plan again\./);
  assert.match(t, /61 leads/, 'what Free takes away'); assert.match(t, /don't come back by themselves/);
  assert.doesNotMatch(t, /You keep Pro until/);
  assert.doesNotMatch(text(html({ ...DUE, selling: false })), /buy a plan again/, 'not while nothing is sold');
  // A smaller plan booked, or an end date: no obstacle
  h = html({ ...DUE, next: { plan: 'starter', at: END } });
  assert.deepEqual(buttons(h).map(b => b[0]), ['manage', 'end']); assert.match(text(h), /You move to Starter on 22 January 2027/);
  h = html({ ...DUE, cancelAt: END });
  assert.deepEqual(buttons(h).map(b => b[0]), ['manage', 'end']); assert.match(text(h), /End your plan now/); assert.equal(text(h).split('61 leads').length, 2, 'listed once');
  // Their first payment never went through, so they are on Free all along
  h = html({ ...DUE, plan: 'free', smaller: [] });
  assert.deepEqual(buttons(h).map(b => b[0]), ['manage', 'end']); assert.match(text(h), /Cancelling ends your subscription now/); assert.doesNotMatch(text(h), /Free plan now/);
});

test('overdue for something else, or not known: Stripe\'s page as before, and a way that works when that one can\'t', () => {
  for (const cancel of ['later', '']) {
    let h = html({ ...DUE, cancel });
    assert.deepEqual(buttons(h).map(b => b.slice(0, 2)), [['manage', ''], ['move', 'free']], cancel);
    assert.doesNotMatch(text(h), /ends your Pro plan now|You won't owe/, cancel);
  }
  // Cancelled already, for the end of the month
  let h = html({ ...DUE, cancel: 'later', cancelAt: END });
  assert.match(text(h), /To end it sooner, contact us\./); assert.match(h, /https:\/\/contact\//);
});

test('nothing about ending now is said to anyone else', () => {
  for (const b of [FREE, PRO, { ...PRO, cancelAt: END }, { ...PRO, next: { plan: 'starter', at: END } }, { ...PRO, status: 'unpaid', plan: 'free', smaller: [] }, { ...DUE, manage: false }, { ...DUE, settling: true }]) {
    assert.doesNotMatch(text(html(b)), /ends your|won't owe|two plans|To cancel, contact/); assert.ok(!buttons(html(b)).some(([a]) => a === 'end'));
  }
});

test('a subscription that is not being paid says the plan is off', () => {
  for (const status of ['unpaid', 'paused']) {
    const h = html({ ...PRO, plan: 'free', status, smaller: [] });
    assert.deepEqual(buttons(h).map(b => b.slice(0, 2)), [['manage', ''], ['move', 'free']], status);
    assert.equal(buttons(h)[1][2], 'Cancel the subscription');
    assert.match(text(h), /you're on the Free plan/, status);
    const gone = html({ ...PRO, plan: 'free', status, smaller: [], cancelAt: END });
    assert.deepEqual(buttons(gone), [['manage', '', 'Manage billing']], 'not cancelled twice');
    assert.match(text(gone), /Your subscription is cancelled and ends on 22 January 2027/);
    assert.doesNotMatch(text(gone), /get your plan back/);
  }
});

test('overdue and cancelled, or with a move booked: both are said', () => {
  let h = html({ ...PRO, status: 'past_due', cancelAt: END });
  assert.match(text(h), /didn't go through/);
  // Stripe ends it when its retries run out, which can be before the date the cancellation is for
  assert.match(text(h), /You move to Free on 22 January 2027, or sooner if the payment keeps failing/); assert.doesNotMatch(text(h), /keep Pro until/);
  assert.doesNotMatch(text(h), /stay on it/);
  assert.ok(!buttons(h).some(([, p]) => p === 'free'), 'it is cancelled already');
  h = html({ ...PRO, status: 'past_due', next: { plan: 'starter', at: END } });
  assert.match(text(h), /Update your card/); assert.match(text(h), /You move to Starter on 22 January 2027/);
});

test('while a plan is being switched: no claim which way, nothing to buy, and billing stays in reach', () => {
  const h = html({ ...PRO, settling: true });
  assert.deepEqual(buttons(h), [['manage', '', 'Manage billing']]);
  assert.match(text(h), /Your plan is being updated/);
});

test('cancelled, and a move that is booked: what happens, when, and where to take it back', () => {
  let h = html({ ...PRO, cancelAt: END });
  assert.deepEqual(buttons(h).map(b => b.slice(0, 2)), [['manage', '']]);
  assert.match(text(h), /You keep Pro until 22 January 2027, then move to Free/);
  assert.match(text(h), /61 leads/, 'what Free takes away stays on the page');
  h = html({ ...PRO, next: { plan: 'starter', at: END } });
  assert.match(text(h), /You move to Starter on 22 January 2027/);
  h = html({ ...PRO, next: { plan: '', at: 0 } });
  assert.match(text(h), /change to your plan is booked/i);
  assert.doesNotMatch(text(h), /1970|undefined|null/);
});

test('a subscriber while Stripe cannot be reached from here is told whom to ask', () => {
  for (const status of ['active', 'past_due']) {
    const h = html({ ...PRO, manage: false, status });
    assert.deepEqual(buttons(h), [], status);
    assert.match(text(h), /can't be managed here right now/);
  }
});

test('someone who has left can still open their invoices', () => {
  for (const canBuy of [true, false]) assert.deepEqual(buttons(html({ ...FREE, status: 'canceled', manage: true, canBuy })).slice(0, 1), [['manage', '', 'See past invoices']]);
  assert.match(html({ ...FREE, status: 'canceled', manage: true, canBuy: false }), /https:\/\/contact\//);
});

test('back from paying: nothing to buy, and no claim that it is paid', () => {
  for (const waiting of ['wait', 'long']) {
    const h = html(FREE, { waiting });
    assert.ok(!buttons(h).some(([a]) => a === 'buy'), waiting);
    assert.doesNotMatch(text(h), /plan is on|payment received|thank/i, waiting);
  }
  assert.match(text(html(FREE, { waiting: 'wait' })), /Waiting for Stripe to confirm/);
  assert.match(text(html(FREE, { waiting: 'long' })), /don't pay again/);
  assert.deepEqual(buttons(html(FREE, { waiting: 'long' })), [['check', '', 'Check again']]);
});

test('no customer text has an em-dash', () => {
  const every = [FREE, PRO, { ...FREE, inTrial: true }, { ...PRO, status: 'past_due' }, DUE, { ...PRO, beside: 'work' }, { ...DUE, beside: 'work' }, { ...PRO, beside: 'plans:both' }, { ...DUE, beside: 'plans', cancelAt: END }, { ...PRO, beside: 'gone' }, { ...DUE, cancel: '', next: { plan: 'starter', at: END } }, { ...PRO, cancelAt: END }, { ...PRO, status: 'unpaid' }, { ...FREE, byHand: true, canBuy: false, plan: 'pro' }].map(b => html(b)).join() + html(FREE, { waiting: 'wait' }) + html(FREE, { waiting: 'long' });
  assert.ok(!every.includes('\u2014'));
});

// ── The step before Stripe's page ───────────────────────────────────────────
const step = (buyer = '', country = '', { b = FREE, plan = 'starter' } = {}) => stepHtml({ b, plan, buyer, country, data: DATA, contactUrl: (p) => `https://contact/${p || ''}` });
test('before anything is answered: what it costs, how to pay, who can\'t buy, and two questions with nothing chosen', () => {
  const h = step(), t = text(h);
  assert.match(t, /Starter, \$29 a month/); assert.ok(t.includes(PAY_NOTE));
  assert.ok(h.indexOf('You pay by card') < h.indexOf('<fieldset'), 'said first');
  assert.match(t, /Who is the plan for\?/); assert.match(t, /A business/); assert.match(t, /Me, privately/);
  assert.doesNotMatch(h, / checked| selected/); assert.match(h, /<option value="">Choose a country<\/option>/);
  assert.match(h, /id="buy-where" hidden/, 'the second question depends on the first answer');
  assert.deepEqual(buttons(h), [['plans', '', 'Back to plans']]); assert.doesNotMatch(t, /key information/);
  assert.doesNotMatch(t, /trial/); assert.match(text(step('', '', { b: { ...FREE, inTrial: true } })), /Your trial ends when you pay, and the plan starts at once\./);
});

test('the second question fits the first answer, and every country is there by name', () => {
  assert.match(text(step('business')), /Where is the business based\?/); assert.match(text(step('private')), /Where do you live\?/);
  assert.doesNotMatch(step('business'), /id="buy-where" hidden/);
  const listed = [...step('business').matchAll(/<option value="(\w\w)">([^<]+)</g)];
  assert.deepEqual(listed.map(m => m[1]).sort(), [...COUNTRIES].sort());
  const names = listed.map(m => m[2]); assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
  assert.equal(names[0], 'Afghanistan'); assert.ok(names.indexOf('Åland Islands') < 10, 'not after Z');
  assert.match(step('business'), /isn't listed\? <a[^>]*href="https:\/\/contact\/starter"/);
});

test('both answered: all of the key information, then the way to pay', () => {
  for (const plan of ['starter', 'pro', 'business']) for (const [buyer, country] of [['business', 'DE'], ['private', 'GB']]) {
    const h = step(buyer, country, { plan }), info = keyInfo(DATA.plans.find(p => p.id === plan), buyer, DATA);
    assert.deepEqual(buttons(h), [['plans', '', 'Back to plans'], ['pay', '', 'Go to payment']]);
    assert.ok(text(h).includes(info.title));
    let at = 0; for (const line of info.lines) { const i = text(h).indexOf(line); assert.ok(i > at, line); at = i; }
    assert.ok(h.lastIndexOf('</li>') < h.indexOf('data-act="pay"'), 'read before it'); assert.doesNotMatch(h, /<details/, 'nothing has to be opened');
    assert.match(h, new RegExp(`value="${buyer}" checked`)); assert.match(h, new RegExp(`value="${country}" selected`));
  }
});

test('a buyer we can\'t sell to reads why, and gets neither the information nor a way to pay', () => {
  for (const [buyer, country] of [['private', 'DE'], ['private', 'NO'], ['private', 'RE'], ['business', 'RU'], ['private', 'IR']]) {
    const h = step(buyer, country);
    assert.ok(text(h).includes(refusal(buyer, country)), country); assert.deepEqual(buttons(h).map(x => x[0]), ['plans'], country); assert.doesNotMatch(text(h), /key information|You pay \$/, country);
    assert.doesNotMatch(text(h), /choose .*business|instead/i, 'no hint at another answer');
  }
});

test('no long dash in the step either', () => {
  assert.ok(!/[\u2013\u2014]/.test([step(), step('private', 'DE'), step('business', 'GB'), step('private', 'US', { b: { ...FREE, inTrial: true } })].join()));
});

// ── The page at work, with a pretend server ─────────────────────────────────
function element() {
  return { hidden: false, textContent: '', disabled: false, dataset: {}, listeners: {}, sets: 0, _html: '', buttons: [],
    set innerHTML(v) { this._html = v; this.sets++; }, get innerHTML() { return this._html; },
    addEventListener(t, f) { this.listeners[t] = f; }, querySelectorAll() { return this.buttons; }, querySelector() { return null; }, focus() {}, scrollIntoView() {} };
}
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function rig(answers, { post = { ok: true, status: 200, json: { url: 'https://checkout.stripe.com/c/1' } } } = {}) {
  const els = {}, calls = [], went = [], told = [], timers = [];
  const win = element();
  const page = makeBillingPage({
    document: { getElementById: (id) => (els[id] ||= element()) }, window: win, API_BASE: 'API',
    apiFetch: async (url, o = {}) => {
      calls.push([o.method || 'GET', url.replace('API', ''), o.body ? JSON.parse(o.body) : undefined]);
      let r = o.method === 'POST' ? post : { ok: true, status: 200, json: answers.length > 1 ? answers.shift() : answers[0] };
      if (r.json instanceof Error) throw r.json;
      if (typeof r === 'function') r = await r();
      return { ok: r.ok, status: r.status, json: async () => r.json };
    },
    loadPlans: async () => DATA, contactUrl: () => 'https://contact/', go: (u) => went.push(u), onChange: (b) => told.push(b),
    setTimeout: (f, ms) => { timers.push([f, ms]); return timers.length; },
  });
  const press = async (act, plan = '') => {
    const btn = Object.assign(element(), { dataset: { act, plan }, textContent: 'Press me' });
    els['billing-body'].buttons = [btn];
    await els['billing-body'].listeners.click({ target: { closest: () => btn }, preventDefault() {} });
    return btn;
  };
  const change = (target) => r.els['billing-body'].listeners.change({ target });
  const answer = (buyer = 'business', country = 'GB') => { if (buyer) change({ name: 'buyer', value: buyer }); if (country) change({ id: 'buy-country', value: country }); };
  // To Stripe the way a client goes: the plan, both questions, then the button
  const pay = async (plan, ...answers) => { await press('buy', plan); answer(...answers); return press('pay'); };
  const tick = async () => { const t = timers.shift(); if (!t) return false; t[0](); await settle(); return t[1]; };
  const r = { page, els, calls, went, told, timers, press, answer, pay, tick, win };
  return r;
}

test('buying goes to Stripe\'s page for that plan, and presses once', async () => {
  const r = rig([FREE]); await r.page.open(); await settle();
  const btn = await r.pay('pro', 'private', 'US');
  assert.deepEqual(r.calls.at(-1), ['POST', '/api/billing/checkout', { plan: 'pro', buyer: 'private', country: 'US', info: INFO_VERSION }]);
  assert.deepEqual(r.went, ['https://checkout.stripe.com/c/1']);
  assert.equal(btn.disabled, true, 'it stays off while the browser leaves');
  await r.press('pay');
  assert.equal(r.went.length, 1);
});

test('"Upgrade" opens the step, and nothing goes to Stripe before both questions are answered', async () => {
  const r = rig([FREE]); await r.page.open(); await settle();
  let on = ''; r.els['buy-title'] = Object.assign(element(), { focus: () => { on = 'title'; } });
  await r.press('buy', 'pro');
  assert.match(text(r.els['billing-body'].innerHTML), /Pro, \$79 a month/); assert.equal(on, 'title', 'the keyboard is at its heading');
  assert.equal(r.calls.filter(c => c[0] === 'POST').length, 0);
  await r.press('pay'); assert.equal(r.calls.filter(c => c[0] === 'POST').length, 0, 'no answers');
  r.answer('business', ''); await r.press('pay'); assert.equal(r.calls.filter(c => c[0] === 'POST').length, 0, 'one answer');
  r.answer('private', 'FR'); await r.press('pay'); assert.equal(r.calls.filter(c => c[0] === 'POST').length, 0, 'a buyer we can\'t sell to');
  assert.equal(r.went.length, 0);
});

test('an answer changes only what depends on it: the questions are not drawn again', async () => {
  const r = rig([FREE]); await r.page.open(); await settle(); await r.press('buy', 'starter');
  const drawn = r.els['billing-body'].sets, at = (id) => r.els[id];
  r.answer('business', '');
  assert.equal(at('buy-where').hidden, false); assert.equal(at('buy-country-label').textContent, 'Where is the business based?'); assert.equal(at('buy-more').innerHTML, '');
  r.answer('', 'DE');
  assert.match(at('buy-more').innerHTML, /data-act="pay"/); assert.match(text(at('buy-more').innerHTML), /your business's first BytesFX plan/); assert.equal(at('buy-told').textContent, 'The key information is below.');
  // The other question is about another place, so its answer is asked for again
  r.answer('private', '');
  assert.equal(at('buy-country-label').textContent, 'Where do you live?'); assert.equal(at('buy-country').value, ''); assert.equal(at('buy-more').innerHTML, ''); assert.equal(at('buy-told').textContent, '');
  r.answer('', 'DE');
  assert.doesNotMatch(at('buy-more').innerHTML, /data-act="pay"/); assert.equal(at('buy-told').textContent, refusal('private', 'DE'));
  r.answer('', 'GB'); assert.match(text(at('buy-more').innerHTML), /You can change your mind within 14 days of buying and get a full refund\. To do so, email contact@bytesfx\.com\./);
  r.answer('', ''); r.els['billing-body'].listeners.change({ target: { id: 'buy-country', value: '' } }); assert.equal(at('buy-more').innerHTML, '', 'taken back');
  assert.equal(r.els['billing-body'].sets, drawn);
  // Something else on the page that changes is none of its business
  r.els['billing-body'].listeners.change({ target: { id: 'other', value: 'US' } }); assert.equal(at('buy-more').innerHTML, '');
});

test('"Back to plans" shows the plans, with the keyboard where it was, and keeps the answers', async () => {
  const r = rig([FREE]); await r.page.open(); await settle(); await r.press('buy', 'pro'); r.answer('private', 'US');
  let on = ''; r.els['billing-body'].querySelector = (q) => ({ focus: () => { on = q; } });
  await r.press('plans');
  assert.deepEqual(buttons(r.els['billing-body'].innerHTML).map(x => x[0]), ['buy', 'buy', 'buy']); assert.equal(on, '[data-act="buy"][data-plan="pro"]');
  await r.press('buy', 'starter');
  assert.match(r.els['billing-body'].innerHTML, /value="private" checked/); assert.match(r.els['billing-body'].innerHTML, /value="US" selected/); assert.match(r.els['billing-body'].innerHTML, /You pay \$29 today/);
});

test('an answer from the server that arrives in the step leaves it alone, unless they can\'t buy any more', async () => {
  for (const [next, stays] of [[{ ...FREE, inTrial: true }, true], [{ ...PRO, plan: 'starter' }, false], [{ ...FREE, plan: 'pro', canBuy: false, byHand: true }, false], [{ ...FREE, canBuy: false, settling: true }, false], [{ ...FREE, selling: false, canBuy: false }, false]]) {
    const r = rig([FREE, next]); await r.page.open(); await settle(); await r.press('buy', 'pro'); r.answer('private', 'US');
    const drawn = r.els['billing-body'].sets; await r.page.open(); await settle();
    assert.equal(r.els['billing-body'].sets === drawn, stays, JSON.stringify(next)); assert.equal(/buy-title/.test(r.els['billing-body'].innerHTML), stays);
    await r.press('pay'); assert.equal(r.calls.filter(c => c[0] === 'POST').length, stays ? 1 : 0);
  }
});

test('a refusal keeps the step and the answers, and a new answer clears it', async () => {
  const r = rig([FREE], { post: { ok: false, status: 409, json: { error: 'This page has changed since you opened it. Reload it to go on.' } } }); await r.page.open(); await settle();
  await r.press('buy', 'pro'); r.answer('private', 'US'); const drawn = r.els['billing-body'].sets;
  await r.press('pay'); await settle();
  assert.match(r.els['billing-error'].textContent, /Reload it/); assert.equal(r.els['billing-body'].sets, drawn);
  await r.press('pay'); assert.deepEqual(r.calls.filter(c => c[0] === 'POST').at(-1)[2], { plan: 'pro', buyer: 'private', country: 'US', info: INFO_VERSION });
  r.answer('business', ''); assert.equal(r.els['billing-error'].textContent, '');
});

test('what went wrong is brought into view: the button can be far below it', async () => {
  for (const [b, act, open] of [[FREE, 'pay', true], [DUE, 'end', false]]) {
    const r = rig([b], { post: { ok: false, status: 409, json: { error: 'No.' } } }); await r.page.open(); await settle();
    if (open) { await r.press('buy', 'pro'); r.answer(); }
    const order = []; r.els['billing-error'] = Object.assign(element(), { scrollIntoView: () => order.push(`seen: ${r.els['billing-error'].textContent}`) });
    await r.els['billing-body'].listeners.click({ target: { closest: () => Object.assign(element(), { dataset: { act }, focus: () => order.push('focus') }) } }); await settle();
    assert.deepEqual(order, ['focus', 'seen: No.'], act);
  }
});

test('after a payment page that didn\'t open, the questions can be answered again', async () => {
  const r = rig([FREE], { post: { ok: false, status: 503, json: { error: 'No.' } } }); await r.page.open(); await settle(); await r.press('buy', 'pro'); r.answer();
  const field = element(), btn = Object.assign(element(), { dataset: { act: 'pay' } }); r.els['billing-body'].buttons = [btn, field];
  const pressed = r.els['billing-body'].listeners.click({ target: { closest: () => btn } }); assert.equal(field.disabled, true);
  await pressed; assert.equal(field.disabled, false);
});

test('back from Stripe and in the step again: the earlier press no longer touches the page', async () => {
  const r = rig([FREE]); await r.page.open(); await settle(); await r.pay('pro');
  r.win.listeners.pageshow({ persisted: true }); await settle();
  await r.press('buy', 'starter'); r.answer('private', 'US'); let drawn = r.els['billing-body'].sets;
  await r.tick(); assert.equal(r.els['billing-body'].sets, drawn, 'the 10 seconds of the first press');
  await r.press('pay'); await r.press('pay'); assert.equal(r.went.length, 2, 'and it doesn\'t switch the buttons on early');
  await r.tick(); assert.equal(r.els['billing-body'].sets, drawn + 1, 'the second press has its own');
});

test('the browser brings back a step that was left without paying: the plans, and nothing answered', async () => {
  const r = rig([FREE]); await r.page.open(); await settle(); await r.press('buy', 'pro'); r.answer('private', 'US');
  r.win.listeners.pageshow({ persisted: true }); await settle();
  assert.equal(buttons(r.els['billing-body'].innerHTML)[0][0], 'buy');
  await r.press('buy', 'pro'); assert.doesNotMatch(r.els['billing-body'].innerHTML, / checked| selected/);
});

test('an "Upgrade" button elsewhere shows the plans, not the step of another plan', async () => {
  const r = rig([FREE]); await r.page.open(); await settle(); await r.press('buy', 'starter');
  r.page.showPlans(); await r.page.open(); await settle();
  assert.deepEqual(buttons(r.els['billing-body'].innerHTML).map(x => x[0]), ['buy', 'buy', 'buy']);
  assert.match(read('dashboard/main.js'), /billingPage\.takes\('starter'\)\) \{ e\.preventDefault\(\); billingPage\.showPlans\(\); switchView\('billing'\); \}/, 'the trial line too');
});

test('a screen reader hears each question with its answers, and what an answer leads to', () => {
  const h = step('private', 'DE');
  assert.match(h, /<fieldset class="buy-who">\s*<legend>Who is the plan for\?<\/legend>/); assert.equal(h.split('type="radio" name="buyer"').length, 3);
  assert.match(h, /<label for="buy-country" id="buy-country-label">/); assert.match(h, /<select id="buy-country"/);
  assert.match(h, /id="buy-title" tabindex="-1"/);
  assert.ok(h.includes(`role="status">${refusal('private', 'DE').replaceAll("'", '&#x27;')}<`)); assert.match(step('business', 'DE'), /role="status">The key information is below\.</); assert.match(step(), /role="status"></);
});

test('while Stripe is being opened the answers can\'t be changed', async () => {
  let posted; const r = rig([FREE], { post: { ok: false, status: 503, json: new Promise(res => { posted = res; }) } }); await r.page.open(); await settle();
  await r.press('buy', 'pro'); r.answer('private', 'US');
  let asked = ''; const body = r.els['billing-body']; body.querySelectorAll = (q) => { asked = q; return body.buttons; };
  const pressed = r.press('pay'); await settle();
  assert.match(asked, /input/); assert.match(asked, /select/);
  r.answer('business', 'DE'); posted({ error: 'No.' }); await pressed;
  await r.press('pay'); assert.equal(r.calls.filter(c => c[0] === 'POST').at(-1)[2].buyer, 'private', 'as it was sent the first time');
});

test('Manage billing, a move and a cancel open the portal, naming the plan', async () => {
  const r = rig([PRO]); await r.page.open(); await settle();
  await r.press('manage'); assert.deepEqual(r.calls.at(-1), ['POST', '/api/billing/portal', {}]);
  const r2 = rig([PRO]); await r2.page.open(); await settle();
  await r2.press('move', 'free'); assert.deepEqual(r2.calls.at(-1), ['POST', '/api/billing/portal', { plan: 'free', beside: '', mark: '' }]);
  const r3 = rig([PRO]); await r3.page.open(); await settle();
  await r3.press('move', 'starter'); assert.deepEqual(r3.calls.at(-1), ['POST', '/api/billing/portal', { plan: 'starter' }]);
});

test('a refusal is shown in the server\'s words, the button comes back, and the page looks again', async () => {
  const r = rig([FREE, PRO], { post: { ok: false, status: 409, json: { error: 'You already have a subscription.' } } });
  await r.page.open(); await settle();
  const btn = await r.pay('starter'); await settle();
  assert.equal(r.els['billing-error'].textContent, 'You already have a subscription.');
  assert.equal(btn.disabled, false); assert.equal(btn.textContent, 'Press me');
  assert.deepEqual(r.calls.at(-1).slice(0, 2), ['GET', '/api/billing?check=1']);
  assert.match(r.els['billing-body'].innerHTML, /Renews on/);
  const down = rig([FREE], { post: { json: new Error('offline') } }); await down.page.open(); await settle();
  await down.pay('starter');
  assert.match(down.els['billing-error'].textContent, /Check your connection/);
  assert.equal(down.went.length, 0);
});

test('back from paying: it asks until the plan is on, then says so', async () => {
  const r = rig([FREE, { ...PRO, plan: 'free', settling: true }, { ...PRO, plan: 'starter' }]);
  r.page.expect('done'); await r.page.open(); await settle();
  assert.equal(r.calls[0][1], '/api/billing?check=1');
  assert.match(r.els['billing-body'].innerHTML, /Waiting for Stripe/);
  assert.equal(r.els['billing-status'].textContent, '');
  await r.tick();
  assert.equal(r.els['billing-status'].textContent, '', 'being switched on is not on yet');
  await r.tick();
  assert.equal(r.els['billing-status'].textContent, 'Your Starter plan is on.');
  assert.equal(r.told.at(-1).plan, 'starter', 'the rest of the dashboard hears of it');
  assert.equal(r.timers.length, 0, 'and it stops asking');
});

test('it stops asking after about a minute, and says not to pay again', async () => {
  const r = rig([FREE]); r.page.expect('done'); await r.page.open(); await settle();
  let total = 0, n = 0;
  for (let ms; n < 50 && (ms = await r.tick()) !== false; n++) total += ms;
  assert.ok(total >= 45000 && total <= 90000, String(total)); assert.ok(n <= 12, String(n));
  assert.match(r.els['billing-body'].innerHTML, /pay again/);
  const before = r.calls.length;
  await r.press('check'); await settle();
  assert.ok(r.calls.length > before);
});

test('leaving the payment page claims nothing about a client who has paid, or who has no page', async () => {
  for (const b of [PRO, { ...FREE, settling: true, canBuy: false }, { ...FREE, show: false }]) {
    const r = rig([b]); r.page.expect('cancelled'); await r.page.open(); await settle();
    assert.equal(r.els['billing-status'].textContent, '');
  }
});

test('a plan that is still being switched is looked at again until it is done', async () => {
  const r = rig([{ ...PRO, settling: true }, { ...PRO, settling: true }, { ...PRO, settling: true }, PRO]); await r.page.open(); await settle();
  assert.match(r.els['billing-body'].innerHTML, /being updated/);
  let n = 0; while (n < 50 && await r.tick() !== false) n++;
  assert.match(r.els['billing-body'].innerHTML, /Renews on/);
  assert.ok(r.calls.slice(1).every(c => c[1].endsWith('?check=1')));
  assert.ok(n <= 3, String(n));
  assert.equal(r.els['billing-status'].textContent, '', 'no payment was waited for, so none is announced');
});

test('a switch that takes too long: the page stops promising to update itself, and can be asked to look', async () => {
  const r = rig([{ ...PRO, settling: true }]); await r.page.open(); await settle();
  let n = 0; while (n < 50 && await r.tick() !== false) n++;
  assert.ok(n < 50);
  const h = r.els['billing-body'].innerHTML;
  assert.doesNotMatch(h, /updates by itself/);
  assert.match(text(h), /still being updated/);
  assert.match(h, /<a class="bill-a" href="https:\/\/contact\/"[^>]*>contact us<\/a>/);
  assert.deepEqual(buttons(h), [['check', '', 'Check again'], ['manage', '', 'Manage billing']]);
  const calls = r.calls.length;
  await r.press('check'); await settle();
  assert.equal(r.calls.length, calls + 1);
  assert.match(r.els['billing-body'].innerHTML, /updates by itself/);
  assert.doesNotMatch(r.els['billing-body'].innerHTML, /payment/, 'nobody paid just now');
});

test('opening the page again while it is asking looks once more, and starts no second round', async () => {
  const r = rig([FREE]); r.page.expect('done'); await r.page.open(); await settle();
  const calls = r.calls.length; await r.page.open(); await settle();
  assert.equal(r.calls.length, calls + 1); assert.equal(r.timers.length, 1);
  assert.match(r.els['billing-body'].innerHTML, /Waiting for Stripe/);
});

test('"Try again" asks at once, also while a payment is waited for', async () => {
  const r = rig([new Error('offline'), FREE]); r.page.expect('done'); await r.page.open(); await settle();
  assert.match(r.els['billing-body'].innerHTML, /data-act="reload"/);
  await r.press('reload'); await settle();
  assert.match(r.els['billing-body'].innerHTML, /Waiting for Stripe/);
});

test('if the browser never leaves for Stripe, the buttons come back', async () => {
  const r = rig([FREE]); await r.page.open(); await settle();
  await r.pay('pro', 'private', 'US');
  const drawn = r.els['billing-body'].sets;
  assert.ok(await r.tick() >= 5000);
  assert.equal(r.els['billing-body'].sets, drawn + 1);
  assert.match(r.els['billing-body'].innerHTML, /value="private" checked/, 'with their answers'); assert.match(r.els['billing-body'].innerHTML, /value="US" selected/);
  await r.press('pay'); assert.equal(r.went.length, 2);
});

test('after a refusal the keyboard is where it was, or on the page if that button has gone', async () => {
  for (const isConnected of [true, false]) {
    const r = rig([FREE], { post: { ok: false, status: 409, json: { error: 'No.' } } }); await r.page.open(); await settle(); await r.press('buy', 'pro'); r.answer();
    let on = ''; r.els['billing-body'].focus = () => { on = 'page'; };
    const btn = Object.assign(element(), { dataset: { act: 'pay' }, isConnected, focus: () => { on = 'button'; } });
    await r.els['billing-body'].listeners.click({ target: { closest: () => btn } });
    assert.equal(on, isConnected ? 'button' : 'page');
  }
});

const GONE = { ...FREE, status: 'canceled', manage: true };
const DONE = (bill) => ({ post: { ok: true, status: 200, json: { ended: true, bill } } });
test('"Cancel my plan now" ends it, and says only what is known about the money', async () => {
  for (const [bill, words] of [['mixed', 'Your plan has ended. Your last bill may also have other work on it. We\'ll contact you about it.'], ['void', 'Your plan has ended. You don\'t owe the plan fee for this month.'], ['paid', 'Your plan has ended. Your payment went through at the same moment. We\'ll refund the plan fee.'], ['', 'Your plan has ended.']]) {
    const r = rig([DUE, GONE], DONE(bill)); await r.page.open(); await settle();
    const btn = await r.press('end'); await settle();
    assert.deepEqual(r.calls.slice(1).map(c => c.slice(0, 2)), [['POST', '/api/billing/cancel'], ['GET', '/api/billing?check=1']]);
    assert.equal(r.els['billing-status'].textContent, words); assert.equal(r.els['billing-error'].textContent, '');
    assert.equal(r.went.length, 0); assert.equal(btn.disabled, false);
    assert.match(r.els['billing-body'].innerHTML, /See past invoices/); assert.equal(r.told.at(-1).plan, 'free');
  }
});

test('a page that didn\'t know what cancelling does is told, and offers it', async () => {
  const r = rig([{ ...DUE, cancel: '' }], { post: { ok: false, status: 409, json: { error: 'Cancelling ends your plan now.', cancel: 'now' } } }); await r.page.open(); await settle();
  await r.press('move', 'free'); await settle();
  assert.equal(r.els['billing-error'].textContent, 'Cancelling ends your plan now.');
  assert.deepEqual(buttons(r.els['billing-body'].innerHTML).map(b => b[0]), ['manage', 'end']);
  // Paid meanwhile: what the server said about cancelling is over
  const paid = rig([{ ...DUE, cancel: '' }, PRO], { post: { ok: false, status: 409, json: { error: 'No.', cancel: 'now' } } }); await paid.page.open(); await settle();
  await paid.press('move', 'free'); await settle();
  assert.ok(!buttons(paid.els['billing-body'].innerHTML).some(b => b[0] === 'end'));
});

test('after cancelling, the keyboard is on the page', async () => {
  const r = rig([DUE, GONE], DONE('void')); await r.page.open(); await settle();
  let on = ''; r.els['billing-body'].focus = () => { on = 'page'; };
  await r.els['billing-body'].listeners.click({ target: { closest: () => Object.assign(element(), { dataset: { act: 'end' }, isConnected: false }) } });
  assert.equal(on, 'page');
});

test('pressed once while it works, and nothing is claimed before the server answers', async () => {
  let posted; const r = rig([DUE, GONE], { post: { ok: true, status: 200, json: new Promise(res => { posted = res; }) } }); await r.page.open(); await settle();
  const first = r.press('end'); await settle(); r.press('end'); r.press('manage'); await settle();
  assert.equal(r.calls.filter(c => c[0] === 'POST').length, 1);
  assert.equal(r.els['billing-status'].textContent, ''); assert.match(r.els['billing-body'].innerHTML, /Cancel my plan now/);
  posted({ ended: true, bill: 'void' }); await first;
  assert.match(r.els['billing-status'].textContent, /has ended/);
});

test('ended, but the page still shows the plan: it looks again until it is gone', async () => {
  const r = rig([DUE, DUE, { ...GONE, settling: true }, GONE], DONE('void')); await r.page.open(); await settle();
  const done = r.press('end'); await settle();
  assert.equal(r.els['billing-status'].textContent, '');
  await r.tick();
  assert.equal(r.els['billing-status'].textContent, '', 'not while it is still being switched');
  await r.tick(); await done;
  assert.equal(r.els['billing-status'].textContent, 'Your plan has ended. You don\'t owe the plan fee for this month.');
  const slow = rig([DUE], DONE('void')); await slow.page.open(); await settle();
  const never = slow.press('end'); await settle(); let n = 0, total = 0; for (let ms; n < 20 && (ms = await slow.tick()) !== false; n++) total += ms; await never;
  assert.ok(n > 2 && total <= 30000, n + ' ' + total);
  assert.equal(slow.els['billing-status'].textContent, 'Your plan has ended. This page shows it soon.');
});

test('a refusal, or no answer: the server is asked where things stand before anything is said', async () => {
  const no = { ok: false, status: 502, json: { error: 'Nothing has been cancelled. Please contact us.' } };
  let r = rig([DUE], { post: no }); await r.page.open(); await settle(); await r.press('end'); await settle();
  assert.equal(r.els['billing-error'].textContent, 'Nothing has been cancelled. Please contact us.'); assert.equal(r.els['billing-status'].textContent, '');
  assert.equal(r.calls.at(-1)[1], '/api/billing?check=1'); assert.equal(r.timers.length, 0);
  r = rig([DUE], { post: { json: new Error('offline') } }); await r.page.open(); await settle();
  let end = r.press('end'); await settle(); for (let n = 0; n < 20 && await r.tick() !== false; n++); await end;
  assert.match(r.els['billing-error'].textContent, /We couldn't confirm that your plan was cancelled/); assert.doesNotMatch(r.els['billing-error'].textContent, /didn't work|Nothing/);
  // The answer was lost, but it did end
  r = rig([DUE, DUE, GONE], { post: { json: new Error('offline') } }); await r.page.open(); await settle();
  end = r.press('end'); await settle(); await r.tick(); await end;
  assert.equal(r.els['billing-status'].textContent, 'Your plan has ended.'); assert.equal(r.els['billing-error'].textContent, '');
});

const SAYS_WORK = /Your other monthly work with BytesFX is billed together with this plan\. Cancelling stops that monthly payment too, on the same day\. We'll contact you about the other work\./;
test('a smaller plan is booked: they can still cancel, and are told that it cancels the move too', () => {
  const booked = { ...PRO, next: { plan: 'starter', at: END } };
  let h = html(booked), t = text(h);
  assert.deepEqual(buttons(h).map(b => b.slice(0, 2)), [['manage', ''], ['move', 'free']]);
  assert.match(t, /What changes on Starter/); assert.match(t, /You keep Pro until 22 January 2027/); assert.match(t, /61 leads/);
  assert.match(t, /This also cancels your move to Starter\. If you renew later, you stay on Pro\./);
  t = text(html({ ...booked, status: 'past_due', cancel: 'now' }));
  assert.match(t, /This also cancels your move to Starter\./); assert.doesNotMatch(t, /If you renew later/, 'it ends now');
  for (const cancel of ['later', '']) assert.deepEqual(buttons(html({ ...booked, status: 'past_due', cancel })).map(b => b.slice(0, 2)), [['manage', ''], ['move', 'free']], cancel);
  h = html({ ...PRO, next: { plan: '', at: 0 } });
  assert.deepEqual(buttons(h).map(b => b.slice(0, 2)), [['manage', ''], ['move', 'free']]); assert.match(text(h), /This also cancels the change that is booked\./);
});

test('a plan on trial in Stripe has the same buttons as an active one', () => {
  assert.deepEqual(buttons(html({ ...PRO, status: 'trialing' })), buttons(html(PRO)));
});

test('other monthly work on the subscription: that its payment stops too is said before every way to cancel', () => {
  const work = { ...PRO, beside: 'work' };
  for (const b of [work, { ...work, status: 'past_due', cancel: 'later' }, { ...work, status: 'past_due', cancel: '' }, { ...work, next: { plan: 'starter', at: END } }]) {
    const h = html(b); assert.match(text(h), SAYS_WORK); assert.ok(h.indexOf('billed together') < h.indexOf('data-plan="free"'));
  }
  const now = html({ ...DUE, beside: 'work' });
  assert.match(text(now), /Cancelling stops that monthly payment too, today\./); assert.ok(now.indexOf('billed together') < now.indexOf('data-act="end"'));
  assert.match(text(html({ ...DUE, beside: 'work', cancelAt: END })), /that monthly payment too, today\./);
  assert.match(text(html({ ...work, cancelAt: END })), /The payment for your other monthly work with BytesFX stops on the same day\. We'll contact you about it\./);
  for (const status of ['unpaid', 'paused']) {
    const h = html({ ...work, plan: 'free', status, smaller: [] });
    assert.match(text(h), SAYS_WORK, status); assert.ok(h.indexOf('billed together') < h.indexOf('Cancel the subscription<'), status);
    assert.equal(buttons(h).filter(([, p]) => p === 'free').length, 1, status);
  }
  assert.doesNotMatch(text(html(PRO)), /other monthly work/);
});

test('a plan that is billed with other work: Stripe can\'t change it, so they are told to contact us', () => {
  const links = (h) => [...h.matchAll(/<a class="cl-btn" href="https:\/\/contact\/(\w*)"[^>]*>([^<]*)</g)].map(m => [m[1], m[2]]);
  for (const beside of ['work', 'plans:shown', 'plans:both']) for (const status of ['active', 'trialing']) {
    const h = html({ ...PRO, status, beside }), t = text(h);
    assert.ok(!buttons(h).some(([a, p]) => a === 'buy' || (a === 'move' && p !== 'free')), `${beside} ${status} ${JSON.stringify(buttons(h))}`);
    assert.deepEqual(links(h), [['business', 'Contact us'], ['enterprise', 'Talk to us'], ['starter', 'Contact us']], beside);
    assert.match(t, /Your Pro plan is billed together with your other monthly work with BytesFX, so we change it for you\. Contact us to move up\./);
    assert.match(t, /Contact us and we'll make this change for you\./); assert.doesNotMatch(t, /Stripe shows you the difference/);
    assert.match(t, /5,000 chatbot messages a day/, 'what a larger plan adds'); assert.match(t, /2 websites stop showing the chatbot/, 'and what a smaller one takes away');
  }
  // Its price names no plan, so none is named here
  assert.match(text(html({ ...PRO, plan: 'free', smaller: [], beside: 'work' })), /Your subscription is billed together with your other monthly work/);
  // Only the other plan has work on it, or there is none: Stripe can change this one
  for (const beside of ['', 'plans', 'plans:hidden']) {
    const h = html({ ...PRO, beside });
    assert.deepEqual(buttons(h).filter(([a, p]) => a === 'move' && p !== 'free').map(x => x[1]), ['business', 'starter'], beside);
    assert.deepEqual(links(h), [['enterprise', 'Talk to us']], beside); assert.match(text(h), /Stripe shows you the difference/);
  }
});

test('a booked move of a plan that is billed with other work: Stripe\'s page can\'t take it back, so it isn\'t said', () => {
  const booked = { ...PRO, next: { plan: 'starter', at: END } }, t = text(html({ ...booked, beside: 'work' }));
  assert.match(t, /You move to Starter on 22 January 2027\. To stay on Pro, contact us ?\./); assert.doesNotMatch(t, /Update plan/);
  assert.match(text(html(booked)), /then Update plan, then Cancel change/);
});

test('two plans: they choose on Stripe\'s page, and nothing here guesses', () => {
  for (const b of [PRO, DUE, { ...DUE, cancel: 'later' }, { ...PRO, next: { plan: 'starter', at: END } }, { ...PRO, plan: 'free', status: 'unpaid', smaller: [] }, { ...PRO, plan: 'free', status: 'paused', smaller: [] }]) {
    const h = html({ ...b, beside: 'plans' });
    assert.match(text(h), /You have two plans\. Open the one you want to cancel on Stripe's page\./, b.status);
    assert.ok(buttons(h).some(([a, p, l]) => a === 'manage' && !p && l === 'See my plans'), b.status);
    assert.ok(!buttons(h).some(([a, p]) => a === 'end' || p === 'free'), b.status); assert.doesNotMatch(text(h), /both payments/);
  }
  for (const who of ['shown', 'hidden', 'both']) assert.match(text(html({ ...PRO, beside: `plans:${who}` })), /One of them is billed together with other work\. Cancelling that one stops both payments\./);
  // The one that is shown is cancelled already
  let h = html({ ...PRO, beside: 'plans', cancelAt: END }), t = text(h);
  assert.match(t, /You keep Pro until 22 January 2027\. Your other plan goes on\./); assert.doesNotMatch(t, /move to Free|What changes on Free|two plans/); assert.deepEqual(buttons(h), [['manage', '', 'Manage billing']]);
  assert.match(text(html({ ...PRO, beside: 'plans:shown', cancelAt: END })), /The payment for your other monthly work that is billed with it stops on the same day\./);
  h = html({ ...DUE, beside: 'plans', cancelAt: END }); t = text(h);
  assert.deepEqual(buttons(h).map(b => b[0]), ['manage', 'end']); assert.match(t, /Your other plan goes on\./); assert.doesNotMatch(t, /to Free|61 leads|other monthly work|buy a plan again/);
  assert.match(text(html({ ...DUE, beside: 'plans:shown', cancelAt: END })), /that monthly payment too, today\./);
  assert.doesNotMatch(text(html({ ...DUE, beside: 'plans:hidden', cancelAt: END })), /other monthly work/);
});

test('the plan was taken off by hand: they are told whom to ask, and no button touches the other work', () => {
  for (const b of [PRO, DUE, { ...DUE, cancelAt: END }, { ...PRO, plan: 'free', status: 'unpaid', smaller: [] }, { ...PRO, plan: 'free', status: 'paused', smaller: [] }]) {
    const h = html({ ...b, beside: 'gone' });
    assert.ok(buttons(h).every(([a]) => a === 'manage'), JSON.stringify(buttons(h))); assert.match(text(h), /Your plan can't be cancelled here\. Contact us and we'll do it\./); assert.match(h, /https:\/\/contact\//);
  }
  assert.doesNotMatch(text(html({ ...PRO, beside: 'gone', cancelAt: END })), /can't be cancelled/, 'it is cancelled already');
  assert.doesNotMatch(text(html({ ...PRO, beside: 'gone' })), /Renews on/, 'Stripe doesn\'t charge for it');
});

test('a press carries what the page said, so that nobody cancels more than they were told of', async () => {
  let r = rig([{ ...PRO, beside: 'work', mark: 'm1' }]); await r.page.open(); await settle();
  await r.press('move', 'free'); assert.deepEqual(r.calls.at(-1)[2], { plan: 'free', beside: 'work', mark: 'm1' });
  r = rig([{ ...DUE, beside: 'work', mark: 'm1' }, GONE], DONE('mixed')); await r.page.open(); await settle();
  await r.press('end'); await settle(); assert.deepEqual(r.calls.find(c => c[0] === 'POST')[2], { beside: 'work', mark: 'm1' });
});

test('something else was found when they pressed: it is shown, also when the page can\'t look again', async () => {
  const no = { ok: false, status: 409, json: { error: 'Read below.', status: 'past_due', beside: 'work', cancel: 'now' } };
  for (const again of [new Error('offline'), { ...PRO, checked: false }]) for (const [act, plan] of [['move', 'free'], ['end', '']]) {
    const r = rig([PRO, again], { post: no }); await r.page.open(); await settle();
    await r.press(act, plan); await settle();
    const h = r.els['billing-body'].innerHTML;
    assert.equal(r.els['billing-error'].textContent, 'Read below.'); assert.ok(buttons(h).some(([a]) => a === 'end'), act); assert.match(text(h), /that monthly payment too, today/);
  }
  // It could look for itself: that is newer
  const r = rig([PRO, { ...PRO, checked: true }], { post: no }); await r.page.open(); await settle(); await r.press('move', 'free'); await settle();
  assert.ok(!buttons(r.els['billing-body'].innerHTML).some(([a]) => a === 'end'));
});

test('a client whose price names no plan can cancel too, and is told nothing about a plan they don\'t have', () => {
  for (const beside of ['', 'work']) for (const [status, cancel] of [['active'], ['trialing'], ['past_due', 'later'], ['past_due', '']]) {
    const h = html({ ...PRO, plan: 'free', smaller: [], status, cancel, beside });
    assert.ok(buttons(h).some(([a, p]) => a === 'move' && p === 'free'), status + beside); assert.doesNotMatch(text(h), /You keep Free|move to Free/);
  }
});

test('a cancelled subscription that gives no plan, or of which the plan was taken off: only when it ends is said', () => {
  for (const b of [{ ...PRO, plan: 'free', smaller: [] }, { ...PRO, beside: 'gone' }]) {
    let t = text(html({ ...b, cancelAt: END }));
    assert.match(t, /Your subscription is cancelled and ends on 22 January 2027\./); assert.doesNotMatch(t, /move to Free|You keep|To stay on|What changes on Free/);
    t = text(html({ ...b, status: 'past_due', cancel: 'later', cancelAt: END }));
    assert.match(t, /and your subscription is cancelled\. It ends on 22 January 2027, or sooner if the payment keeps failing\./); assert.doesNotMatch(t, /move to Free|What changes on Free/);
  }
  assert.doesNotMatch(text(html({ ...DUE, cancelAt: END })), /buy a plan again/, 'another subscription may still be in the way');
});

test('overdue, and another plan is cancelled already but still runs: they are not said to move to Free, or to lose the wrong plan', () => {
  const b = { ...DUE, plan: 'starter', beside: 'ending' };
  for (const x of [b, { ...b, cancelAt: END }]) {
    const h = html(x), t = text(h);
    assert.ok(buttons(h).some(([a]) => a === 'end')); assert.match(t, /This ends the plan with the overdue payment now, not at the end of the month\. You keep your other plan until it ends\./);
    assert.doesNotMatch(t, /your Starter plan now|Cancel and move to Free|61 leads|buy a plan again/);
  }
  assert.doesNotMatch(text(html(b)), /You keep Starter|to stay on it/);
  for (const cancel of ['later', '']) { const h = html({ ...b, cancel }); assert.ok(buttons(h).some(([a, p]) => a === 'move' && p === 'free')); assert.match(text(h), /This cancels the plan with the overdue payment\. Your other plan is cancelled already\./); assert.doesNotMatch(text(h), /move to Free|61 leads/); }
  assert.match(text(html({ ...b, beside: 'ending:shown' })), /that monthly payment too, today\./); assert.doesNotMatch(text(html(b)), /other monthly work/);
});

test('a plan cancelled at Stripe beside another is not named: the page may show the name of the other', () => {
  const t = text(html({ ...DUE, plan: 'starter', beside: 'plans', cancelAt: END }));
  assert.match(t, /This ends the plan you cancelled now, not at the end of the month\./); assert.doesNotMatch(t, /your Starter plan now/);
});

test('refused, and another plan is shown by then: the refusal is what is said', async () => {
  const two = { ...DUE, beside: 'plans', cancelAt: END, mark: 'm1' };
  const r = rig([two, { ...PRO, plan: 'starter', mark: 'm2' }], { post: { ok: false, status: 409, json: { error: 'Your billing has changed.' } } }); await r.page.open(); await settle();
  await r.press('end'); await settle(); assert.equal(r.els['billing-error'].textContent, 'Your billing has changed.'); assert.equal(r.els['billing-status'].textContent, '');
});

test('one of two plans was ended here: it is done when the other one is shown', async () => {
  const two = { ...DUE, beside: 'plans', cancelAt: END, mark: 'm1' }, other = { ...PRO, plan: 'starter', beside: '', mark: 'm2', smaller: [] };
  const r = rig([two, two, other], DONE('void')); await r.page.open(); await settle();
  const done = r.press('end'); await settle(); assert.equal(r.els['billing-status'].textContent, '');
  await r.tick(); await done;
  assert.equal(r.els['billing-status'].textContent, 'Your plan has ended. You don\'t owe the plan fee for this month.');
  assert.match(text(r.els['billing-body'].innerHTML), /Starter plan/); assert.equal(r.timers.length, 0);
});

test('leaving the payment page says that nothing was charged', async () => {
  const r = rig([FREE]); r.page.expect('cancelled'); await r.page.open(); await settle();
  assert.equal(r.calls[0][1], '/api/billing?check=1', 'Stripe is asked first: another tab may have paid');
  assert.match(r.els['billing-status'].textContent, /Nothing was charged/);
  assert.match(r.els['billing-body'].innerHTML, /data-act="buy"/);
});

test('back from Manage billing: Stripe is asked, not its message waited for', async () => {
  const r = rig([PRO]); r.page.expect('back'); await r.page.open(); await settle();
  assert.equal(r.calls[0][1], '/api/billing?check=1');
  assert.equal(r.els['billing-status'].textContent, '');
});

test('the browser\'s Back button brings a page whose buttons work', async () => {
  const r = rig([FREE]); await r.page.open(); await settle();
  await r.pay('pro', 'private', 'US');
  r.win.listeners.pageshow({ persisted: true }); await settle();
  assert.equal(buttons(r.els['billing-body'].innerHTML)[0][0], 'buy', 'the plans');
  await r.press('buy', 'starter'); assert.doesNotMatch(r.els['billing-body'].innerHTML, / checked| selected/, 'each purchase is asked about anew');
  r.answer(); await r.press('pay');
  assert.equal(r.went.length, 2);
});

test('an unchanged answer does not redraw the page: an opened plan stays open', async () => {
  const r = rig([PRO]); await r.page.open(); await settle();
  const drawn = r.els['billing-body'].sets;
  await r.page.open(); await settle();
  assert.equal(r.els['billing-body'].sets, drawn);
});

test('an answer that arrives while Stripe is being opened leaves the pressed button alone', async () => {
  let late, posted;
  const r = rig([FREE, new Promise(res => { late = res; })], { post: { ok: false, status: 503, json: new Promise(res => { posted = res; }) } });
  await r.page.open(); await settle();
  const again = r.page.open(); await settle();
  const pressed = r.pay('pro'); await settle();
  const drawn = r.els['billing-body'].sets;
  late({ ...FREE, inTrial: true }); await again; await settle();
  assert.equal(r.els['billing-body'].sets, drawn);
  posted({ error: 'No.' }); await pressed;
  assert.equal(r.els['billing-error'].textContent, 'No.');
  await r.press('plans');
  assert.match(r.els['billing-body'].innerHTML, /pay today/, 'and is shown once they are back at the plans');
});

test('an old answer that arrives last is not used', async () => {
  let old;
  const r = rig([new Promise(res => { old = res; }), PRO]);
  const first = r.page.start(); await settle();
  await r.page.open(); await settle();
  old(FREE); await first; await settle();
  assert.equal(r.told.at(-1).plan, 'pro');
  assert.equal(r.page.takes('starter'), true);
  assert.equal(r.told.length, 1);
});

test('when it can\'t be loaded the page says so, with a way to try again', async () => {
  const r = rig([new Error('offline')]); await r.page.open(); await settle();
  assert.match(r.els['billing-body'].innerHTML, /data-act="reload"/);
  assert.equal(r.told.length, 0);
});

test('an upgrade button leads here only for a client who can buy or change here, and never for Enterprise', async () => {
  for (const [b, plan, here] of [[FREE, 'pro', true], [PRO, 'business', true], [PRO, 'enterprise', false], [{ ...FREE, selling: false, canBuy: false, show: false }, 'pro', false], [{ ...FREE, plan: 'pro', byHand: true, canBuy: false }, 'business', false], [{ ...PRO, manage: false }, 'business', false]]) {
    const r = rig([b]); await r.page.start(); await settle();
    assert.equal(r.page.takes(plan), here, `${b.plan} ${plan}`);
  }
  assert.equal(rig([FREE]).page.takes('pro'), false, 'not before the server has answered');
});

test('the failed-payment line is on every page, for a payment that failed and nothing else', async () => {
  for (const [b, shown] of [[PRO, false], [FREE, false], [{ ...PRO, status: 'past_due' }, true], [{ ...PRO, status: 'unpaid', plan: 'free' }, true], [{ ...PRO, status: 'past_due', manage: false }, false], [{ ...PRO, status: 'past_due', cancelAt: END }, false]]) {
    const r = rig([b]); await r.page.start(); await settle();
    assert.equal(r.els['billing-banner'].hidden, !shown, `${b.status}`);
  }
});

// ── Coming back from Stripe ─────────────────────────────────────────────────
test('the way back survives a sign-in, and leaves the address clean', () => {
  const m = new Map(), store = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
  const urls = [];
  const at = (search) => keepBillingReturn({ location: { href: `https://web.bytesfx.com/dashboard/${search}` }, history: { replaceState: (a, b, u) => urls.push(String(u)) }, localStorage: store });
  at('?billing=done&x=1');
  assert.equal(urls[0], 'https://web.bytesfx.com/dashboard/?x=1');
  assert.equal(takeAfterSigninView(store), 'billing-done');
  assert.equal(takeAfterSigninView(store), null, 'once');
  at('?billing=evil'); at('');
  assert.equal(m.has(AFTER_SIGNIN_KEY), false);
  assert.equal(urls.length, 1);
});

// ── How the dashboard holds it ──────────────────────────────────────────────
test('the page and its menu button are hidden until the server says otherwise', () => {
  const page = read('dashboard/index.html');
  assert.match(page, /<button class="nav-item" data-view="billing" id="billing-nav" hidden>/);
  assert.match(page, /<section id="billing-view" class="view hidden">/);
  assert.match(page, /<div id="billing-banner"[^>]*hidden>/);
  const src = read('dashboard/main.js');
  assert.match(src, /billing: 'Plan & billing'/);
  assert.match(src, /getElementById\('billing-nav'\)\.hidden = !b\.show;/);
  assert.match(src.slice(src.indexOf("if (userRole !== 'admin') {\n        const clientsNav"), src.indexOf('startLogsBadge();\n')), /billingPage\.start\(\);/, 'asked for clients only');
  assert.match(src, /if \(fromStripe\) \{ billingPage\.expect\(fromStripe\); requestedView = 'billing'; \}/);
  assert.match(src, /switchView\(requestedView === \(userRole === 'admin' \? 'billing' : 'site-settings'\) \? 'leads'/);
  assert.match(src, /planStatus\.plan !== b\.plan \|\| planStatus\.inTrial !== b\.inTrial\)\) loadPlanStatus\(\);/);
  // An empty line that is not drawn is not read out when it fills
  assert.match(read('dashboard/style.css'), /#billing-view > \.acc-status:empty \{ display: block; margin: 0; \}/);
  assert.match(page, /<div id="billing-body" class="acc-wrap" tabindex="-1">/);
  assert.match(src, /if \(viewName === 'billing'\) billingPage\.open\(\);/);
  // The way back is taken from the address before anything can sign the client in
  assert.ok(src.indexOf('keepBillingReturn(') > 0 && src.indexOf('keepBillingReturn(') < src.indexOf('(async () => {'));
  // Once a plan is bought, the "Free Plan" line has to go: the banner has a state for "nothing to say"
  const banner = src.slice(src.indexOf('function renderPlanBanner()'), src.indexOf('// --- User Profile ---'));
  assert.match(banner, /\} else banner\.style\.display = 'none';/);
  assert.match(read('dashboard/style.css'), /\.nav-item\[hidden\] \{ display: none; \}/, 'the menu button\'s own display would show it');
});

// main.js is a plain script, so the two functions that decide this are taken out of it and run
async function openDashboard(kept, { role = 'client', show = true, own = '' } = {}) {
  const src = read('dashboard/main.js'), cut = (from, to) => { const a = src.indexOf(from), z = src.indexOf(to, a); assert.ok(a > 0 && z > a, from); return src.slice(a, z); };
  const kv = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const els = new Map(), views = [], news = [], localStorage = kv(), nothing = () => {};
  const el = (id) => { if (!els.has(id)) els.set(id, { hidden: true, open: false, style: {}, on: {}, classList: { add() {}, remove() {} }, remove() {}, showModal() { this.open = true; }, addEventListener(type, f) { this.on[type] = f; } }); return els.get(id); };
  keepBillingReturn({ location: { href: `https://web.bytesfx.com/dashboard/${kept && `?billing=${kept}`}` }, history: { replaceState() {} }, localStorage });
  runInNewContext(`let setupGuideLoaded = false;\n${cut('function showDashboard() {', 'let sessionWatcherStarted')}\n${cut('function openSetupGuide(', '// "Got it"')}\nshowDashboard();`, {
    URLSearchParams, document: { getElementById: el, querySelector: () => el('nav'), body: el('body') }, window: { location: { search: own && `?view=${own}` } }, sessionStorage: kv(), localStorage,
    guideBox: el('setup-guide'), userRole: role, API_BASE: '', loginOverlay: el('login'), dashboardContainer: el('dash'), deviceForget: { syncMenuItem: nothing }, CL: {},
    apiFetch: async () => ({ ok: true, json: async () => (role === 'admin' ? { show: false } : { show, clientId: 'acme-1' }) }),
    billingPage: { start: nothing, expect: (how) => news.push(how) }, switchView: (v) => views.push(v), linkedMessage: () => null, forgetShared: nothing, takeAfterSigninView,
    startLogsBadge: nothing, loadPlanStatus: nothing, loadMailBanner: nothing, loadUserProfile: nothing, startSessionWatcher: nothing,
  });
  await new Promise(done => setTimeout(done));
  return { guide: el('setup-guide'), menu: el('setup-guide-btn'), views, news };
}

test('back from Stripe, the setup guide does not cover the news: it opens on the next visit, or from the menu', async () => {
  for (const how of ['done', 'cancelled', 'back']) {
    const { guide, menu, views, news } = await openDashboard(how);
    assert.deepEqual([views, news], [['billing'], [how]]);
    assert.equal(menu.hidden, false, 'the menu has it at once');
    assert.equal(guide.open, false, how);
    menu.on.click();
    assert.equal(guide.open, true, 'and opens it');
  }
  assert.equal((await openDashboard('')).guide.open, true, 'every other visit, until "Got it"');
  assert.equal((await openDashboard('', { show: false })).guide.open, false, 'not after "Got it"');
  assert.equal((await openDashboard('done', { own: 'logs' })).guide.open, true, 'a tab that was opened for something else shows no news');
  const admin = await openDashboard('', { role: 'admin' });
  assert.deepEqual([admin.guide.open, admin.menu.hidden], [false, true], 'an admin has no guide');
});
