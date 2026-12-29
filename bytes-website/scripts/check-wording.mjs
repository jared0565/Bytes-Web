// Fails the build when a page says something about people's information or our prices that isn't true, or
// asks people to "agree to" the Privacy Policy: a policy explains what we do, nobody has to agree to it.
//
// Run by "npm run build" after vite build, so it reads the pages exactly as they are deployed.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatLimits } from '../public/dashboard/billing-page.js';
import { keyInfo } from '../public/dashboard/buy-step.js';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (!existsSync(dist)) { console.error('[wording] dist was not built'); process.exit(1); }
const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => join(f.parentPath, f.name));
const read = (f) => readFileSync(f, 'utf8');
const text = (s) => s.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, '').replace(/&#0?39;|&#x27;|&rsquo;|’/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };

const page = (p) => { const f = join(dist, p); if (!existsSync(f)) { fails.push(`${p} was not built`); return ''; } return text(read(f)); };
// The contact form is written by the homepage's script, so its line is read from the built script
const formLines = files.filter(f => /[\\/]assets[\\/].*\.js$/.test(f)).flatMap(f => [...read(f).matchAll(/class="hx-disclaimer"[^>]*>([\s\S]*?)<\/p>/g)]).map(m => m[1]);
check(formLines.length === 1, `expected one line under the contact form, found ${formLines.length}`);
const form = text(formLines.join(' '));

const says = (where, copy, sentence) => check(copy.includes(sentence), `${where} does not say "${sentence}"`);
const POLICY = 'Our Privacy Policy explains how we use your information.';
says('the contact form', form, `${POLICY} We don't sell it.`);
check(formLines.every(l => l.includes('href="/privacy-policy.html"')), 'the contact form does not link the Privacy Policy');
says('the sign-up page', page('onboarding/index.html'), `By continuing you agree to our Terms. ${POLICY}`);
says('the terms', page('terms-of-service.html'), 'Our Privacy Policy explains how we use personal information.');

// What stays after a deletion, as the system works today
const deletion = page('data-deletion.html');
says('the Data Deletion page', deletion, 'Any other personal data you provided to us, except what is listed below');
says('the Data Deletion page', deletion, 'your sign-up email address, account reference and website address');
says('the Data Deletion page', deletion, 'invoices and payment records');
says('the Data Deletion page', deletion, 'database backups for up to 30 days');

// How long things are kept, on both pages: the periods of the two nightly jobs in crm-api (forgetOldOwnLeads and
// forgetOldAccounts, "Time limits" in the knowledge base). Change the jobs and these sentences together
const retention = page('privacy-policy.html');
for (const [where, copy] of [['the Data Deletion page', deletion], ['the Privacy Policy', retention]]) {
    says(where, copy, 'Chats on our own website: 12 months after the last message');
    says(where, copy, 'Inquiries sent through our contact form or chat: 24 months after the last contact between us, or longer if you become our customer');
    says(where, copy, 'Your contact details and what you asked for are part of the inquiry, even if you gave them in a chat.');
    says(where, copy, "Copies in our own mailbox aren't deleted automatically. We delete them when you ask.");
    says(where, copy, 'After that, we keep a scrambled code made from the account reference, so that the reference is never used again.');
    // It goes with the account (the client delete in crm-api, tested in its clientdel suite)
    check(!/account number/i.test(copy), `${where} says that we keep the account number from Google, Facebook or LinkedIn`);
}
says('the Data Deletion page', deletion, 'account reference and website address, for 24 months');
says('the Data Deletion page', deletion, 'The 24 months start when your account is deleted.');
says('the Privacy Policy', retention, 'for 24 months after your account is deleted, to stop repeat free trials');
says('the Privacy Policy', retention, 'database backups for up to 30 days');

// Where fonts come from. The pages ask for Google Fonts, but Cloudflare Fonts serves them from our own address. That is a
// setting in Cloudflare which this build can't see (knowledge base, section 10). crm-api's own pages are not behind it
const cookies = page('cookie-policy.html');
says('the Cookie Policy', cookies, 'The fonts on this website come from our own web address.');
says('the Cookie Policy', cookies, 'when you confirm an inquiry by email or unsubscribe, your browser fetches the fonts from Google Fonts');

// Prices. If BytesFX registers for VAT, this sentence changes on the same day, in both places and here
const PRICES = "Chatbot plan prices are in US dollars. The price shown is the total you pay us. We don't add VAT at the moment.";
says('the pricing section', page('ai-chatbot/index.html'), PRICES);
const billing = join(dist, 'dashboard', 'billing-page.js');
says('Plan & billing', existsSync(billing) ? read(billing) : '', PRICES);
// The key information before payment says it too. New words there need a new INFO_VERSION (buy-step.js)
const plans = JSON.parse(read(join(dist, 'plans.json')));
for (const buyer of ['business', 'private']) says('the key information before payment', keyInfo(plans.plans.find(p => p.price > 0), buyer, plans).lines.join(' '), "in US dollars. We don't add VAT.");
check(existsSync(join(dist, 'dashboard', 'buy-step.js')), 'the step before payment (dashboard/buy-step.js) was not built');

// The limits of one chat and one visitor, in the words of Plan & billing (tested in test-billing-page.mjs)
says('the pricing section', page('ai-chatbot/index.html'), chatLimits(plans));

// AI writes the replies in the chat: visitors read it before the first message, in the same words on our own two
// chats (which carry the policy link) and in clients' chat box, and the policy says what it means for them
const AI_NOTE = "You're chatting with an AI assistant, not a person. It can make mistakes.";
for (const p of ['index.html', 'ai-chatbot/index.html']) {
    const f = join(dist, p), html = existsSync(f) ? read(f) : '';
    const note = html.match(/<p id="chatAiNote"[^>]*>([\s\S]*?)<\/p>/);
    check(note && !/^<p[^>]*\s(hidden|style|aria-hidden)\b/.test(note[0]), `the note on ${p} is hidden, or has a style of its own`);
    check(note && text(note[1]) === `${AI_NOTE} How we use your information` && note[1].includes('href="/privacy-policy.html"'), `the chat on ${p} does not say "${AI_NOTE}" with a link to the policy`);
    check(note && html.indexOf(note[0]) < html.indexOf('id="chat-messages"'), `the note on ${p} is not above the messages`);
}
const widget = join(dist, 'widget.js');
check(existsSync(widget) && read(widget).includes(AI_NOTE), "clients' chat box (widget.js) does not carry the same note");
const policy = page('privacy-policy.html');
says('the Privacy Policy', policy, 'Our chat uses AI to write replies, and it tells you so when it opens.');
says('the Privacy Policy', policy, 'It writes some of the emails we send you, which may go out without a person reading them first, and helps us draft proposals.');
says('the Privacy Policy', policy, 'we send your messages, what you write in our contact form, and sometimes your name and email address, to companies that provide AI models');
says('the Privacy Policy', policy, 'Hosting, infrastructure and AI providers necessary to operate our website and chat, to write emails and proposals, and to store your data');
says('the dashboard', page('dashboard/index.html'), "When AI writes the replies, the chat tells visitors so. This can't be switched off.");
says('the dashboard', page('dashboard/index.html'), 'Even with guided questions, AI may use those details to write emails to them and draft proposals, so say that too.');
const notes = join(dist, 'dashboard', 'mode-notes.js');
check(existsSync(notes) && !/no AI(?! in the chat)/.test(read(notes)), 'the note under Bot Mode says "no AI", but AI may still use the details (say "no AI in the chat")');

// No page anywhere asks people to agree to the policy, or promises that nothing is shared (we use suppliers)
const pages = files.filter(f => f.endsWith('.html')).map(f => [relative(dist, f), text(read(f))]);
for (const [where, copy] of [...pages, ['the contact form', form]]) {
    check(!/never share/i.test(copy), `${where} says that we never share information`);
    const asked = copy.split(/(?<=[.!?])\s+/).find(s => /agree(ing)? to\b.*Privacy Policy/i.test(s));
    check(!asked, `${where} asks people to agree to the Privacy Policy: "${asked}"`);
}

if (fails.length) {
    fails.forEach(f => console.error(`[wording] ${f}`));
    process.exit(1);
}
console.log(`[wording] ${pages.length} pages: the Privacy Policy, Data Deletion, price and AI wording is in place`);
