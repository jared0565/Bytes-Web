// What a buyer is asked and shown before Stripe's page (public/dashboard/buy-step.js). The page and crm-api both read it.
//
// Every sale keeps the version of the text its buyer saw. So each version's exact words stay in
// crm-api-worker/test/key-info/<version>.json. They are written by hand, and a file is never changed once it has been live:
// new words, or a new price, need a new INFO_VERSION with a file of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INFO_VERSION, PAY_NOTE, BUYERS, COUNTRIES, answered, refusal, keyInfo, agreeText, countryName, boughtFor } from '../public/dashboard/buy-step.js';

const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const DATA = json('../public/plans.json');
const EU = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' ');
const EU_REGIONS = 'AX GF GP MF MQ RE YT'.split(' ');
const NOBODY = 'BY CU IR KP RU SY'.split(' ');

test('the words are those kept for this version, for every plan that is sold and both kinds of buyer', () => {
  assert.match(INFO_VERSION, /^\d{4}-\d\d-\d\d[a-z]?$/);
  const kept = json(`../crm-api-worker/test/key-info/${INFO_VERSION}.json`), sold = DATA.plans.filter(p => p.price > 0);
  assert.equal(PAY_NOTE, kept.note);
  assert.deepEqual(Object.keys(kept.plans), sold.map(p => p.id));
  for (const plan of sold) {
    for (const buyer of BUYERS) assert.deepEqual(keyInfo(plan, buyer, DATA), kept.plans[plan.id][buyer], `${plan.id}, ${buyer}`);
    assert.equal(agreeText(plan, DATA, 'https://terms.example/'), kept.plans[plan.id].agree);
  }
});

test('nothing a buyer reads has a long dash', () => {
  const all = [PAY_NOTE, agreeText(DATA.plans[1], DATA, ''), ...BUYERS.flatMap(b => keyInfo(DATA.plans[1], b, DATA).lines), refusal('private', 'FR'), refusal('private', 'NO'), refusal('business', 'RU')].join();
  assert.ok(!/[\u2013\u2014]/.test(all));
});

test('the sentence beside Stripe\'s checkbox fits: Stripe takes 1,200 characters', () => {
  for (const plan of DATA.plans.filter(p => p.price)) assert.ok(agreeText(plan, DATA, `https://${'x'.repeat(100)}.com/`).length < 1200);
});

test('both questions need an answer from the lists, and nothing else is one', () => {
  assert.equal(answered('business', 'GB'), true); assert.equal(answered('private', 'US'), true);
  for (const [buyer, country] of [['', 'GB'], ['business', ''], [undefined, undefined], ['company', 'GB'], ['business', 'gb'], ['business', 'ZZ'], ['business', 'GB '], ['__proto__', 'GB'], ['business', '__proto__'], [['business'], 'GB'], ['business', ['GB']], ['business', 'GB US'], [null, null], [{}, {}]]) {
    assert.equal(answered(buyer, country), false, JSON.stringify([buyer, country]));
  }
});

test('the countries: every ISO code once, and Kosovo', () => {
  assert.equal(COUNTRIES.length, 250); assert.equal(new Set(COUNTRIES).size, 250);
  assert.ok(COUNTRIES.every(c => /^[A-Z]{2}$/.test(c))); assert.ok(COUNTRIES.includes('XK'));
  for (const c of COUNTRIES) assert.ok(countryName(c) && countryName(c) !== c, `${c} has no name`);
  assert.equal(new Set(COUNTRIES.map(countryName)).size, 250, 'two with one name can\'t be told apart');
});

test('a private person in the EU, Norway, Iceland or Liechtenstein can\'t buy, and a business there can', () => {
  assert.equal(EU.length, 27);
  for (const c of [...EU, ...EU_REGIONS]) assert.equal(refusal('private', c), 'We don\'t sell paid plans to private individuals who live in the EU yet. Your Free plan goes on as it is.', c);
  assert.equal(refusal('private', 'NO'), 'We don\'t sell paid plans to private individuals who live in Norway yet. Your Free plan goes on as it is.');
  for (const c of ['IS', 'LI']) assert.match(refusal('private', c), new RegExp(`live in ${countryName(c)} yet`));
  assert.match(refusal('private', 'SJ'), /^We don't sell paid plans to private individuals/, 'Svalbard is in Norway');
  for (const c of [...EU, ...EU_REGIONS, 'NO', 'IS', 'LI']) assert.equal(refusal('business', c), '', c);
});

test('nobody can buy in the countries we can\'t sell in', () => {
  for (const c of NOBODY) for (const b of BUYERS) assert.equal(refusal(b, c), 'We can\'t sell plans in this country.', `${b} ${c}`);
});

test('everyone else can buy', () => {
  const closed = new Set([...EU, ...EU_REGIONS, ...NOBODY, 'NO', 'IS', 'LI', 'SJ']);
  for (const c of COUNTRIES.filter(c => !closed.has(c))) for (const b of BUYERS) assert.equal(refusal(b, c), '', `${b} ${c}`);
  for (const c of ['GB', 'US', 'CH', 'CA', 'AU', 'UA']) assert.ok(!closed.has(c) && COUNTRIES.includes(c), c);
});

test('a name never fails, whatever it is asked for', () => {
  assert.equal(countryName('DE'), 'Germany'); assert.equal(countryName('GB'), 'United Kingdom');
  for (const odd of ['', 'x', '<b>', undefined, null]) assert.equal(typeof countryName(odd), 'string', String(odd));
});

test('BytesFX is told who bought, only when both answers are known', () => {
  assert.equal(boughtFor({ buyer: 'business', country: 'DE' }), 'Bought for a business. Country: Germany.');
  assert.equal(boughtFor({ buyer: 'private', country: 'US' }), 'Bought by a private individual. Country: United States.');
  for (const m of [undefined, null, {}, { buyer: 'business' }, { country: 'DE' }, { buyer: 'x', country: 'DE' }, { buyer: 'business', country: '<b>' }]) assert.equal(boughtFor(m), '', JSON.stringify(m));
});
