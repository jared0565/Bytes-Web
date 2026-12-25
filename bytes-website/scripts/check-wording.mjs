// Fails the build when a page says something about people's information or our prices that isn't true, or
// asks people to "agree to" the Privacy Policy: a policy explains what we do, nobody has to agree to it.
//
// Run by "npm run build" after vite build, so it reads the pages exactly as they are deployed.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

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
says('the Data Deletion page', deletion, 'the account number that company gave us for you');
says('the Data Deletion page', deletion, 'invoices and payment records');
says('the Data Deletion page', deletion, 'database backups for up to 30 days');

// Prices. If BytesFX registers for VAT, this sentence changes on the same day, in both places and here
const PRICES = "Chatbot plan prices are in US dollars. The price shown is the total you pay us. We don't add VAT at the moment.";
says('the pricing section', page('ai-chatbot/index.html'), PRICES);
const billing = join(dist, 'dashboard', 'billing-page.js');
says('Plan & billing', existsSync(billing) ? read(billing) : '', PRICES);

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
console.log(`[wording] ${pages.length} pages: the Privacy Policy, Data Deletion and price wording is in place`);
