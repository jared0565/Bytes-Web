// The global error handler's log line. crm-api logs errors only (no per-request lines), so this
// line is the only place a crash shows which route failed. It must never carry the query string:
// sign-in nonces, unsubscribe tokens and emails travel there.
const mod = await import('./src/index.js');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);

const lines = [];
const realError = console.error;
console.error = (...args) => lines.push(args.map(a => a instanceof Error ? `${a.message} ${a.stack}` : String(a)).join(' '));

// A store that fails, so /api/register-session throws into app.onError.
const broken = { get: async () => { throw new Error('kv down'); }, put: async () => {}, delete: async () => {} };
const env = { OAUTH_TOKENS: broken, CLIENT_SETTINGS: broken, JWT_SECRET: 'x' };
const req = new Request('http://x/api/register-session?token=secret-probe&email=probe%40x.com', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ setupToken: '11111111-2222-4333-8444-555555555555' }),
});
const res = await mod.__app.fetch(req, env, { waitUntil: p => p });
const body = await res.json().catch(() => ({}));
console.error = realError;

const line = lines.find(l => l.startsWith('[CRM-API ERROR]')) || '';
ok('the caller gets the generic 500 reply, not the error', res.status === 500 && body.error === 'Something went wrong. Please try again.' && !JSON.stringify(body).includes('kv down'), `${res.status} ${JSON.stringify(body)}`);
ok('the error line names the method and route', line.includes('POST /api/register-session'), line.slice(0, 160));
ok('the error line never carries the query string', line !== '' && !line.includes('secret-probe') && !line.includes('probe%40x.com') && !line.includes('?'), line.slice(0, 160));
ok('the error itself is still logged, with its stack', line.includes('kv down') && line.includes('at '), line.slice(0, 160));

// The configs behind it. The per-request line records request headers (sign-in cookies, most likely the IP), and
// the privacy policy says IPs are kept for an hour at most, so crm-api stays errors-only. Issues detects crashes,
// 5xx replies and error logs without that line, and the email alert is built on it.
const { readFileSync } = await import('node:fs');
const crmToml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const chatJsonc = readFileSync(new URL('../../../../chatbot-api/wrangler.jsonc', import.meta.url), 'utf8');
ok('crm-api keeps logs errors-only (no per-request line)', /\[observability\.logs\][^\[]*invocation_logs\s*=\s*false/.test(crmToml));
ok('crm-api removes query strings from logged URLs', /\[observability\][^\[]*redact_query_string\s*=\s*true/.test(crmToml));
ok('crm-api has Workers Issues on', /\[observability\.issues\][^\[]*enabled\s*=\s*true/.test(crmToml));
ok('chatbot-api has Workers Issues on', /"issues"\s*:\s*\{\s*"enabled"\s*:\s*true/.test(chatJsonc));

// chatbot-api is the worker behind the chat widget, so its per-request lines carried the visitor's IP address
// (`cf-connecting-ip`, `x-real-ip`), kept 3 days on the Free plan and 7 on Paid. It is errors-only as well, and the
// country is logged by the worker instead: the country code and the chatbot, and nothing about the request.
ok('chatbot-api keeps logs errors-only (no per-request line)', /"logs"\s*:\s*\{[^}]*"invocation_logs"\s*:\s*false/.test(chatJsonc));
const chatSrc = readFileSync(new URL('../../../../chatbot-api/src/index.ts', import.meta.url), 'utf8');
const countryLog = (chatSrc.match(/console\.log\(\{[^}]*country[^}]*\}\)/) || [''])[0];
ok('chatbot-api logs the country of a chat', countryLog !== '' && /clientId/.test(countryLog), countryLog.slice(0, 120));
ok('the country line carries no IP address and no headers', countryLog !== '' && !/\bip\b|header/i.test(countryLog), countryLog.slice(0, 120));
