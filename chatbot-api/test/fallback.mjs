// The email models' backup chain (LlmService, used by the CRM for drafting and reading emails).
const { LlmService } = await import('./bundle.mjs');
const ok = (l, c, x = '') => console.log(c ? 'PASS' : 'FAIL', l, x);
console.error = () => {}; // the service logs the model failures these checks cause on purpose

// OpenRouter's model list: a newer Anthropic model sits above Haiku 5.5, as it does on the live list
const RECENT = Math.floor(Date.now() / 1000) - 30 * 86400; // listed a month ago: the picker leaves out lines over 12 months old
const ROUTER_LIST = [
  { id: 'anthropic/claude-fable-5.2', name: 'Anthropic: Claude Fable 5.2', created: RECENT + 86400, pricing: { prompt: '0.000008', completion: '0.00004' }, supported_parameters: ['reasoning'] },
  { id: 'anthropic/claude-haiku-5.5', name: 'Anthropic: Claude Haiku 5.5', created: RECENT, pricing: { prompt: '0.0000001', completion: '0.0000005' }, supported_parameters: ['reasoning'] },
];

// `answers` decides, per model, whether a call succeeds: a string is the reply, anything else is a failure
let answers = {};
let asked = [], trouble = [];
globalThis.fetch = async (u, o) => {
  const url = String(u), body = o?.body ? JSON.parse(o.body) : {};
  if (url.includes('/webhooks/ai-trouble')) { trouble.push(`${body.problem}:${body.what}`); return new Response('{}'); }
  if (url.includes('openrouter.ai/api/v1/models')) return new Response(JSON.stringify({ data: ROUTER_LIST }));
  const claude = url.includes('api.anthropic.com');
  const model = url.includes('openrouter.ai') ? `openrouter:${body.model}` : claude ? body.model : (url.match(/models\/([^:]+):/) || [])[1];
  asked.push({ model, body });
  const out = answers[model];
  if (claude) return typeof out === 'string' ? new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: out }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } }) : new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  if (typeof out !== 'string') return new Response(JSON.stringify({ error: { message: 'down' } }), { status: 500 });
  return new Response(JSON.stringify(url.includes('openrouter.ai')
    ? { choices: [{ message: { content: out } }] }
    : { candidates: [{ content: { parts: [{ text: out }] } }] }));
};
const service = (env) => { const s = new LlmService(); s.env = env; return s; };
const run = async (env, args, a) => {
  answers = a; asked = [];
  try { return { ...(await service(env).complete({ system: 'Write one line.', prompt: 'Hello', ...args })), order: asked.map(x => x.model).join(' > ') }; }
  catch (e) { return { error: e.message, order: asked.map(x => x.model).join(' > ') }; }
};
const BOTH = { GEMINI_API_KEY: 'test', OPENROUTER_API_KEY: 'test' };
const ALL = { ...BOTH, ANTHROPIC_API_KEY: 'test' };
const FIRST = 'gemini-3.5-flash-lite', LAST = 'claude-haiku-5-5';

let r = await run(BOTH, {}, { [FIRST]: 'From the first backup.' });
ok('the email model fails: the first backup answers', r.text === 'From the first backup.' && r.model === FIRST && r.order === `openrouter:openai/gpt-6-luna > ${FIRST}`, JSON.stringify(r));

r = await run(ALL, {}, { [LAST]: 'From the last backup.' });
ok('the first backup fails too: the last backup answers', r.text === 'From the last backup.' && r.model === LAST && r.order === `openrouter:openai/gpt-6-luna > ${FIRST} > ${LAST}`, JSON.stringify(r));

ok('a Google backup is called with no thinking setting, and Claude at low effort', !('thinkingConfig' in (asked[1].body.generationConfig || {})) && asked[2].body.output_config?.effort === 'low', JSON.stringify(asked.slice(1).map(x => x.body)));

r = await run(BOTH, { model: 'openrouter:anthropic/claude-haiku-5.5' }, { 'openrouter:anthropic/claude-haiku-5.5': 'From the chosen model.' });
ok('a chosen model that works is used and no backup is called', r.text === 'From the chosen model.' && r.order === 'openrouter:anthropic/claude-haiku-5.5', JSON.stringify(r));

r = await run(ALL, {}, {});
ok('every model fails: the service throws after trying each once', /No model could answer/.test(r.error || '') && r.order === `openrouter:openai/gpt-6-luna > ${FIRST} > ${LAST}`, JSON.stringify(r));

r = await run({ GEMINI_API_KEY: 'test' }, {}, { [FIRST]: 'Only Google is set up.' });
ok('with only a Google key its backup is the whole chain: Claude is not asked without a key', r.text === 'Only Google is set up.' && r.order === FIRST, JSON.stringify(r));

r = await run(ALL, {}, {});
await new Promise(res => setTimeout(res, 20));
ok('no model could write an email: the dashboard server is told, and about the credit that ran out', trouble.includes('down:email') && trouble.includes('credit:anthropic') && new Set(trouble).size === trouble.length, trouble.join());
ok('no model that Google has retired or refuses is ever asked', !/gemini-2\.5|gemini-3\.1-flash-lite-preview/.test(r.order), r.order);

// ─── The default chat model ───────────────────────────────────────────────────
// Claude Haiku 5.5: on Anthropic's own API when that key is set, otherwise through OpenRouter.
const worker = (await import('./bundle.mjs')).default;
const catalog = async (env) => JSON.parse(JSON.stringify(await Object.assign(new ((await import('./bundle.mjs')).LlmService)(), { env: env }).catalog()));
const HAIKU_ROUTED = 'openrouter:anthropic/claude-haiku-5.5';

let cat = await catalog(BOTH);
let entry = cat.models.find(m => m.id === HAIKU_ROUTED);
ok('with OpenRouter and Google keys the default is Haiku 5.5 through OpenRouter', cat.defaultModel === HAIKU_ROUTED, cat.defaultModel);
ok('the default is in the model list with its live price, though a newer Anthropic model exists', !!entry && entry.inputPrice === 0.1 && entry.outputPrice === 0.5 && entry.available === true && cat.models.some(m => m.id === 'openrouter:anthropic/claude-fable-5.2'), JSON.stringify(entry));

cat = await catalog({ ...BOTH, ANTHROPIC_API_KEY: 'test' });
entry = cat.models.find(m => m.id === 'claude-haiku-5-5');
ok('with an Anthropic key the default is Haiku 5.5 on Anthropic directly', cat.defaultModel === 'claude-haiku-5-5' && !!entry && entry.available === true, cat.defaultModel);

cat = await catalog({ GEMINI_API_KEY: 'test' });
ok('with only a Google key the default is the first backup model', cat.defaultModel === FIRST, cat.defaultModel);
