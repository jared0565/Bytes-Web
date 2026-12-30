// A sign-up links the new chatbot to an email, and that link is what the dashboard sign-in trusts.
// The onboarding page used to send whatever email was typed into its form. It now sends the proof
// that confirming the emailed link left with it, and the server takes the email from that proof.
// A Google, Facebook or LinkedIn sign-in only fills the email in.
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

test('the page keeps the proof the confirmed link hands back, and takes none from a sign-in', () => {
  assert.doesNotMatch(js, /userData\.signupProof/);
  const at = js.indexOf('function startWithProof(');
  assert.match(js.slice(at, js.indexOf('\n}', at)), /signupProof = proof;/);
});

// ── Signing up with a link sent by email ─────────────────────────────────────
// The dashboard's script: main.js and the sign-in link screen it builds from signin-link.js
const dash = ['main.js', 'signin-link.js'].map(f => readFileSync(new URL(`../public/dashboard/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')).join('\n');
const dashHtml = readFileSync(new URL('../public/dashboard/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// A function's text, from its first line to the first line that closes it at the left margin
const fn = (src, name) => { const at = src.indexOf(`function ${name}(`); assert.notEqual(at, -1, `${name} is gone`); return src.slice(at, src.indexOf('\n}', at)); };

test('the page offers a link by email, and asks our server for it', () => {
  assert.match(html, /<form id="email-link-form"/);
  assert.match(html, /<input type="email" id="email-link-input"/);
  assert.match(js, /\/api\/signup\/email-link`/);
});

test('a link opened from the email is only looked at until the button is pressed', () => {
  const body = fn(js, 'showEmailConfirm');
  const look = body.indexOf('/api/email-link/check`'), press = body.indexOf("addEventListener('click'"), use = body.indexOf('/api/signup/email-confirm`');
  assert.ok(look !== -1 && press !== -1 && use !== -1, 'a step is missing');
  assert.ok(look < press && press < use, 'the link is used up before the button is pressed');
  assert.match(html, /<div id="email-confirm" hidden>/);
});

test('the token is taken out of the address bar before anything else', () => {
  const at = js.indexOf('if (emailToken) {');
  const block = js.slice(at, js.indexOf('} else if (socialToken)', at));
  assert.ok(block.indexOf('replaceState') < block.indexOf('showEmailConfirm('), 'the token stays in the address bar');
});

test('a confirmed email starts the sign-up with its proof', () => {
  assert.match(fn(js, 'showEmailConfirm'), /startWithProof\(\{ name: '', email: data\.email, signupProof: data\.signupProof \}\)/);
});

// Every sign-up confirms its email by link: a sign-in is only a shortcut that fills the address in
test('a sign-in never starts the sign-up by itself', () => {
  const at = js.indexOf('} else if (socialToken) {');
  const block = js.slice(at, js.indexOf("} else if (params.get('social_error'))", at));
  assert.doesNotMatch(block, /startWithProof\(/);
  assert.match(block, /if \(email\) offerEmailLink\(email, name\);/);
});

test('the name a sign-in gave is kept for the address it came with, and used once', () => {
  assert.match(fn(js, 'offerEmailLink'), /keepName\(email, name\);/);
  const body = fn(js, 'nameKeptFor');
  assert.match(body, /localStorage\.removeItem\(NAME_KEY\)/);
  assert.match(body, /kept\.email === String\(email\)\.toLowerCase\(\) \? kept\.name : ''/);
});

// The visitor must verify their email, and is told so in the middle of the screen
test('asking for the link puts the verify notice up, whichever way the visitor started', () => {
  assert.match(html, /<dialog id="verify-notice"/);
  const send = fn(js, 'sendEmailLink');
  assert.ok(send.indexOf('showVerifyNotice(email, false)') !== -1 && send.indexOf('showVerifyNotice(email, false)') < send.indexOf('/api/signup/email-link`'), 'the notice is not up while the link is sent');
  assert.match(send, /showVerifyNotice\(email, true\);/);
  // a typed email and a sign-in both end in the same call
  assert.match(fn(js, 'offerEmailLink'), /sendEmailLink\(email\);/);
  const at = js.indexOf("emailLinkForm.addEventListener('submit'");
  assert.match(js.slice(at, js.indexOf('});', at)), /sendEmailLink\(email\);/);
});

test('the verify notice does not close on Escape, only on choosing another email', () => {
  assert.match(js, /verifyBox\.addEventListener\('cancel', \(e\) => e\.preventDefault\(\)\);/);
  assert.match(html, /id="verify-change"/);
  assert.match(html, /id="verify-again"[^>]*disabled/);
});

test('a refusal takes the verify notice down before it says why', () => {
  const send = fn(js, 'sendEmailLink');
  const down = send.indexOf('closeBox(verifyBox);'), why = send.indexOf('showUsedNotice(refused.error)');
  assert.ok(down !== -1 && down < why, 'the used notice would open under the verify notice');
});

// Someone new who pressed "Log in" is asked whether to create a free trial with that account
test('the dashboard asks before starting a free trial, and carries the sign-in to the sign-up page', () => {
  assert.match(dashHtml, /<dialog id="trial-offer"/);
  assert.match(dashHtml, /Create a free trial with this account\?/);
  const offer = fn(dash, 'showTrialOffer');
  assert.match(offer, /`\/onboarding\/\?social_token=\$\{encodeURIComponent\(signupToken\)\}`/);
  const at = dash.indexOf("params.get('signup_token')");
  const block = dash.slice(at, dash.indexOf('return;', at));
  assert.ok(block.indexOf('replaceState') < block.indexOf('showTrialOffer('), 'the token stays in the address bar');
});

// An email registers once: a used one is told so at once, in a notice over the page
test('a used email is shown the notice, from each place the server can say so', () => {
  assert.match(html, /<dialog id="used-notice"/);
  assert.match(html, /id="used-notice-close"/);
  assert.match(fn(js, 'sendEmailLink'), /if \(res\.status === 409 && refused\.used\) return showUsedNotice\(refused\.error\);/);
  assert.match(fn(js, 'showEmailConfirm'), /res\.status === 409 && data\.used[^\n]*showUsedNotice\(data\.error\)/);
  assert.match(js, /if \(err\.used\) showUsedNotice\(err\.error\);/);
});

test('the admin can see the used emails and release one', () => {
  assert.match(dashHtml, /<tbody id="ue-body">/);
  assert.match(fn(dash, 'loadUsedEmails'), /\/api\/admin\/used-emails`/);
  assert.match(dash, /\/api\/admin\/used-emails\/release`/);
  // Release goes by the key the list shows (the address's form when the mark was made), not the
  // address: a mark left under an older rule is found by its key and could be missed by its address.
  assert.match(fn(dash, 'loadUsedEmails'), /data-key="\$\{escapeHtml\(e\.key \|\| ''\)\}"/);
  assert.match(dash, /body: JSON\.stringify\(key \? \{ key \} : \{ email \}\)/);
  assert.match(fn(dash, 'loadClients'), /loadUsedEmails\(\);/);
});

test('a sign-in that gives an email but no proof is offered the link', () => {
  assert.match(js, /if \(email\) offerEmailLink\(email, name\);/);
});

test('only the provider buttons start a provider sign-in', () => {
  assert.match(js, /querySelectorAll\('\.btn-social\[data-provider\]'\)/);
  assert.match(dash, /querySelectorAll\('\.btn-social\[data-provider\]'\)/);
  assert.doesNotMatch(js, /querySelectorAll\('\.btn-social'\)/);
  assert.doesNotMatch(dash, /querySelectorAll\('\.btn-social'\)/);
});

// A logo loaded from another company's server tells that company who opened the sign-in page
test('the sign-in and sign-up buttons carry the same logos, and neither page loads a picture from elsewhere', () => {
  const logos = (page) => [...page.matchAll(/<button class="btn btn-social[^>]*data-provider="(\w+)">\s*(<svg[\s\S]*?<\/svg>)/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(logos(html).map(l => l[0]), ['google', 'facebook', 'linkedin']);
  assert.deepEqual(logos(dashHtml), logos(html));
  for (const page of [html, dashHtml]) assert.doesNotMatch(page, /<img[^>]*src="(?:https?:)?\/\//);
});

// ── Signing in to the dashboard with a link sent by email ────────────────────
test('the dashboard offers a sign-in link by email', () => {
  assert.match(dashHtml, /<form id="email-signin-form"/);
  assert.match(dash, /\/api\/auth\/email-link`/);
});

test('a sign-in link is only looked at until the button is pressed', () => {
  const body = fn(dash, 'showEmailSignin');
  const look = body.indexOf('/api/email-link/check`'), press = body.indexOf("addEventListener('click'"), use = body.indexOf('/api/auth/email-signin`');
  assert.ok(look !== -1 && press !== -1 && use !== -1, 'a step is missing');
  assert.ok(look < press && press < use, 'the link is used up before the button is pressed');
});

test('the dashboard turns the grant into a session the way every sign-in does', () => {
  assert.match(fn(dash, 'showEmailSignin'), /\?session_grant=\$\{encodeURIComponent\(data\.sessionGrant\)\}/);
  assert.match(fn(dash, 'showEmailSignin'), /nonce: loginNonce\(true\)/);
});

// The empty list is one cell wide: the rule that pushes the Release button to the right must not
// push "No email has signed up yet." to the right edge with it
test('the empty used-emails line is not caught by the action cell\'s alignment', () => {
  const css = readFileSync(new URL('../public/dashboard/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.ue-table td:last-child:not\(\.mc-empty\) \{ text-align: right;/);
  assert.doesNotMatch(css, /\.ue-table td:last-child \{/);
});

test('no em dash in the words these pages add', () => {
  for (const body of [fn(js, 'showEmailConfirm'), fn(js, 'offerEmailLink'), fn(js, 'showUsedNotice'), fn(js, 'showVerifyNotice'), fn(js, 'sendEmailLink'), fn(dash, 'showTrialOffer'), dashHtml.slice(dashHtml.indexOf('<dialog id="trial-offer"'), dashHtml.indexOf('</dialog>', dashHtml.indexOf('<dialog id="trial-offer"'))), fn(dash, 'showEmailSignin'), fn(dash, 'loadUsedEmails'), html.slice(html.indexOf('<dialog id="verify-notice"'))]) assert.doesNotMatch(body.replace(/\/\/.*$/gm, ''), /—/);
});

test('the first step cannot be passed without a sign-in', () => {
  const at = js.indexOf("next1.addEventListener('click'");
  const handler = js.slice(at, js.indexOf('/api/register`', at));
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

// Someone who has just signed up lands in their dashboard signed in: once the chatbot is created
// the page asks the server for a grant and carries it to the dashboard.
const createHandler = () => { const at = js.indexOf("next1.addEventListener('click'"); assert.notEqual(at, -1, 'the create button has no handler'); return js.slice(at, js.indexOf('\n});', at)); };

test('creating the chatbot asks for the grant and carries it to the dashboard', () => {
  const handler = createHandler();
  const made = handler.indexOf('/api/register`'), asked = handler.indexOf('/api/register-session`'), gone = handler.indexOf('location.href = dashboardUrl(grant)');
  assert.ok(made !== -1 && asked !== -1 && gone !== -1, 'a step is missing');
  assert.ok(made < asked && asked < gone, 'the steps are out of order');
  assert.doesNotMatch(handler, /location\.href = '\/dashboard\/'/);
});

test('registration is one screen: name, company and website beside the verified email', () => {
  const form = html.slice(html.indexOf('<div id="signed-in-details" hidden>'), html.indexOf('Already set up?'));
  for (const id of ['client-name', 'client-email', 'company-name', 'company-website', 'btn-next-1']) assert.match(form, new RegExp(`id="${id}"`));
  const handler = createHandler();
  for (const field of ['inputName', 'inputCompany', 'inputWebsite']) assert.match(handler.slice(0, handler.indexOf('/api/register`')), new RegExp(`${field}\\.value`));
});

test('the install and fine-tune steps have left the sign-up page', () => {
  assert.doesNotMatch(html, /id="step-[234]"|class="step-indicator"|id="embed-code"|id="settings-prompt"|id="btn-skip-dash"/);
  assert.doesNotMatch(js, /goToStep\(|\/api\/register-settings`|btn-email-dev/);
});

// ── The setup guide in the dashboard ─────────────────────────────────────────
const guideHtml = dashHtml.slice(dashHtml.indexOf('<dialog id="setup-guide"'), dashHtml.indexOf('</dialog>', dashHtml.indexOf('<dialog id="setup-guide"')));

test('the dashboard has a setup guide with the install code and the next steps', () => {
  assert.match(dashHtml, /<dialog id="setup-guide"/);
  for (const id of ['setup-guide-code', 'setup-guide-copy', 'setup-guide-email-dev', 'setup-guide-done', 'setup-guide-later']) assert.match(guideHtml, new RegExp(`id="${id}"`));
  assert.match(guideHtml, /Where do I paste it\?/);
  assert.match(guideHtml, /data-guide-go="#chatbot-settings-card"/);
  assert.match(guideHtml, /data-guide-go="#cb-email"/);
  // each of those cards has a link in the Chatbot page's own menu, which the guide presses
  assert.match(dashHtml, /<a href="#chatbot-settings-card">/);
  assert.match(dashHtml, /<a href="#cb-email">/);
});

test('the guide is asked for when the dashboard opens, and never for an admin', () => {
  assert.match(fn(dash, 'showDashboard'), /loadSetupGuide\(!fromStripe\);/, 'when it opens by itself: test-billing-page.mjs runs it');
  const load = fn(dash, 'loadSetupGuide');
  assert.match(load, /userRole === 'admin'/);
  assert.ok(load.indexOf("userRole === 'admin'") < load.indexOf('/api/setup-guide`'), 'an admin would ask for a guide');
  assert.match(load, /if \(guide\.show && mayOpen\) openSetupGuide\(guide\.clientId\);/);
});

test('only "Got it" tells the server; "Show me again next time" does not', () => {
  const at = dash.indexOf("getElementById('setup-guide-done')");
  assert.match(dash.slice(at, dash.indexOf('\n});', at)), /\/api\/setup-guide\/seen`, \{ method: 'POST' \}/);
  assert.equal(dash.split('/api/setup-guide/seen`').length, 2, 'something else marks the guide as seen');
});

test('"Setup guide" in the menu opens it again, and is hidden until a client is known', () => {
  assert.match(dashHtml, /<button id="setup-guide-btn"[^>]*hidden>/);
  assert.match(fn(dash, 'loadSetupGuide'), /menu\.addEventListener\('click', \(\) => openSetupGuide\(guide\.clientId\)\);/);
});

test('no em dash in the words of the setup guide', () => {
  for (const body of [guideHtml, fn(dash, 'openSetupGuide'), dash.slice(dash.indexOf("getElementById('setup-guide-email-dev')"), dash.indexOf('\n});', dash.indexOf("getElementById('setup-guide-email-dev')"))), createHandler()]) assert.doesNotMatch(body.replace(/\/\/.*$/gm, ''), /—/);
});

test('the grant travels as the address the dashboard reads', () => {
  assert.match(js, /`\/dashboard\/\?session_grant=\$\{encodeURIComponent\(grant\)\}`/);
});

test('the page no longer offers to use a typed email', () => {
  assert.doesNotMatch(html, /or use your email/i);
  assert.doesNotMatch(js, /use your email below/i);
});
