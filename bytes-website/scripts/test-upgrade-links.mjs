// An upgrade button must offer a plan above the client's own. They used to open the client's current plan:
// a Starter client who pressed "Requires Pro" was sent to Starter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { upgradeTarget } from '../public/dashboard/upgrade-links.js';

const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const ids = JSON.parse(read('plans.json')).plans.map(p => p.id);

test('the next plan up, for every plan in plans.json', () => {
  assert.deepEqual(ids.map(id => upgradeTarget(id)), [...ids.slice(1), null]);
});

test('the plan that has the feature, or the next one up when theirs already has it', () => {
  assert.equal(upgradeTarget('free', 'pro'), 'pro');
  assert.equal(upgradeTarget('starter', 'pro'), 'pro');
  assert.equal(upgradeTarget('starter', 'starter'), 'pro', 'more websites on Starter');
  assert.equal(upgradeTarget('pro', 'starter'), 'business', 'more websites on Pro');
});

test('an admin has no plan to upgrade, and an unknown plan is treated as Free', () => {
  assert.equal(upgradeTarget('agency'), null);
  assert.equal(upgradeTarget(undefined), 'starter');
});

test('every upgrade link on the page goes through it, and a trial has one', () => {
  const src = read('dashboard/main.js');
  const args = (name) => [...src.matchAll(new RegExp(`${name}\\(((?:[^()]|\\([^()]*\\))*)\\)`, 'g'))].map(m => m[1]).sort();
  assert.deepEqual(args('upgradeUrl'), ["'starter'", "'starter'", 'plan']);
  // The buttons go through goUpgrade: to Plan & billing for a client who can buy there, else to the website
  assert.deepEqual(args('goUpgrade'), ['plan', 'upgradeModalPlan', 'upgradeTarget(planStatus.plan)', 'upgradeTarget(planStatus.plan)']);
  assert.match(src, /function goUpgrade\(plan\) \{\n    if \(billingPage\.takes\(plan\)\) \{ billingPage\.showPlans\(\); return switchView\('billing'\); \}\n    window\.open\(upgradeUrl\(plan\), '_blank'\);/);
  assert.match(src, /getElementById\('trial-banner'\)\.addEventListener\('click',[^\n]*billingPage\.takes\('starter'\)/, 'so do the links in the plan banner');
  const trial = src.slice(src.indexOf('Free Trial Active'), src.indexOf('🔒 <strong>Free Plan'));
  assert.match(trial, /upgradeUrl\('starter'\)/);
  // Every feature names a plan that exists
  const wanted = [...src.slice(src.indexOf('const UPGRADE_FEATURES'), src.indexOf('let upgradeModalPlan')).matchAll(/plan: '(\w+)'/g)].map(m => m[1]);
  assert.equal(wanted.length, 4);
  for (const id of wanted) assert.ok(ids.includes(id), id);
});
