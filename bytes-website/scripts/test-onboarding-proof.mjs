// A sign-up links the new chatbot to an email, and that link is what the dashboard sign-in trusts.
// The onboarding page used to send whatever email was typed into its form. It now sends the proof a
// Google, Facebook or LinkedIn sign-in left with it, and the server takes the email from that proof.
//
// The server side is tested in crm-api-worker/test/proof.mjs. This guards the page's side of it: a
// page that went back to sending a typed email would be refused by the server, and nobody could
// sign up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../public/onboarding/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('main.js');
const html = read('index.html');

// The body the page sends to /api/register
const registerBody = () => {
  const at = js.indexOf('/api/register`');
  assert.notEqual(at, -1, 'the page no longer calls /api/register');
  return js.slice(at, js.indexOf('});', at));
};

test('the sign-up sends the proof and no email of its own', () => {
  const body = registerBody();
  assert.match(body, /\bsignupProof\b/);
  assert.doesNotMatch(body, /ownerEmail|registrationData\.email/);
});

test('the page keeps the proof the sign-in hands back', () => {
  assert.match(js, /signupProof = userData\.signupProof/);
});

test('the first step cannot be passed without a sign-in', () => {
  const at = js.indexOf("next1.addEventListener('click'");
  const handler = js.slice(at, js.indexOf('goToStep(2)', at));
  assert.match(handler, /if \(!signupProof/);
});

test('an expired sign-in sends the visitor back to sign in again', () => {
  assert.match(js, /err\.needsSignIn/);
});

test('the email field cannot be typed into', () => {
  const input = html.match(/<input[^>]*id="client-email"[^>]*>/);
  assert.ok(input, 'no email field');
  assert.match(input[0], /\breadonly\b/);
});

test('the details form stays hidden until a sign-in comes back', () => {
  assert.match(html, /<div id="signed-in-details" hidden>/);
  assert.match(js, /getElementById\('signed-in-details'\)\.hidden = false/);
});

// The live site runs scripts late (Cloudflare's Rocket Loader), after the page-loaded event has
// gone by. A script that waits for that event never picks up the sign-in, and the page looks dead.
test('the sign-in is picked up without waiting for a page-loaded event', () => {
  assert.doesNotMatch(js, /addEventListener\(\s*['"](DOMContentLoaded|load)['"]/);
  assert.match(js, /\nhandleSignInReturn\(\);\s*$/);
});

// Someone who has just signed up lands in their dashboard signed in: the server hands back a grant
// at the end of onboarding and the page must carry it to the dashboard, from both ways out.
test('the last step carries the sign-in grant to the dashboard', () => {
  const at = js.indexOf('/api/register-settings`');
  const handler = js.slice(at, js.indexOf('} catch', at));
  assert.match(handler, /dashboardUrl\(done\.sessionGrant\)/);
  assert.doesNotMatch(handler, /location\.href = '\/dashboard\/'/);
});

test('"Skip to my dashboard" asks for the grant and carries it too', () => {
  assert.match(html, /id="btn-skip-dash"/);
  const at = js.indexOf("getElementById('btn-skip-dash')");
  assert.notEqual(at, -1, 'the skip link has no handler');
  const handler = js.slice(at, js.indexOf('\n});', at));
  assert.match(handler, /\/api\/register-session`/);
  assert.match(handler, /location\.href = dashboardUrl\(grant\)/);
});

test('the grant travels as the address the dashboard reads', () => {
  assert.match(js, /`\/dashboard\/\?session_grant=\$\{encodeURIComponent\(grant\)\}`/);
});

test('the page no longer offers to use a typed email', () => {
  assert.doesNotMatch(html, /or use your email/i);
  assert.doesNotMatch(js, /use your email below/i);
});
