// Shared by both workers, so they can't disagree: chatbot-api imports this file too.
//
// Deleting a lead or a chat leaves a mark for a few hours. An open chat may still hold the address, or a message with
// it may be on its way: chatbot-api saves no lead from an address typed before the mark. Typed again after it, it is a
// new enquiry. Both workers make the table, whichever needs it first.
export const MARKS_TABLE = 'CREATE TABLE IF NOT EXISTS deletion_marks (client_id TEXT NOT NULL, mark TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (client_id, mark))';
// Longer than a chat stays open (6 hours, SESSION_TTL_MS in chatbot-api), with room for a reply being written
export const MARK_LIFE_MS = 7 * 3600000;

let warned = false; // worth saying once, not on every lead
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
// An address is marked by a hash, keyed with the secret both workers have. Without the secret it is a plain hash.
/** @param {string | undefined} secret @param {string} clientId @param {unknown} email */
export async function emailMark(secret, clientId, email) {
    const enc = new TextEncoder(), text = enc.encode(`deleted-lead|${clientId}|${plainAddresses(email).trim().toLowerCase()}`);
    if (!secret) {
        if (!warned) { warned = true; console.warn('[Deletion] WEBHOOK_SECRET is not set: marks are not keyed'); }
        return `e:${hex(await crypto.subtle.digest('SHA-256', text))}`;
    }
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return `e:${hex(await crypto.subtle.sign('HMAC', key, text))}`;
}
/** @param {string} sessionId */
export const chatMark = (sessionId) => `s:${sessionId}`;

// An apostrophe counts only between two letters or digits (pat.o'brien@): anywhere else it is a quotation mark
export const EMAIL_RE = /[a-zA-Z0-9._%+\-](?:(?:(?<=[a-zA-Z0-9])'(?=[a-zA-Z0-9]))?[a-zA-Z0-9._%+\-]){0,63}@[a-zA-Z0-9.\-]{1,190}\.[a-zA-Z]{2,24}/;
// Phones type a curly apostrophe. In an address it is the straight one; the rest of the text stays as it was typed
/** @param {unknown} text */
export const plainAddresses = (text) => String(text ?? '').replace(/(?<=[a-zA-Z0-9])’(?=[a-zA-Z0-9][a-zA-Z0-9._%+\-’']{0,63}@)/g, "'");
// The highest amount in a budget as visitors write it ("£800 to £1,500", "5k", "1.500 €", "10 grand"), in whatever currency; 0
// when there is none. A k or an m counts only as a word of its own: "500 max" is 500. A phone number or a year is no amount.
const TIMES = { hundred: 100, k: 1e3, thousand: 1e3, grand: 1e3, mil: 1e3, m: 1e6, million: 1e6 };
const LESS = '(\\b(?:under|below|less than) |< ?)?(?:about |around )?', MONEY = '£|\\$|€|gbp|eur|usd';
const AMOUNT = new RegExp(`${LESS}(?:(${MONEY}) ?|(?<![a-z\\d]|\\d[.,]))(\\d{1,3}(?:[,. ]\\d{3})+(?!\\d)|\\d+)(?:[.,](\\d{1,2})(?!\\d))?(?: ?(${Object.keys(TIMES).join('|')})\\b)?( ?(?:${MONEY}|pounds?|euros?|dollars?))?`, 'g');
const IN_WORDS = new RegExp(`${LESS}(?:an? )?\\b(?:thousands?|grand|mil|million)\\b`); // "a couple of thousand": that much at least
/** @param {unknown} budget */
export const budgetAmount = (budget) => {
    const text = String(budget ?? '').toLowerCase().replace(/\s/g, ' ').replace(/(?:\+|\b0(?:0 ?)?)[1-9](?:[ ().-]*\d){7,}/g, ' ');
    const amounts = [...text.matchAll(AMOUNT)].map(([, less, before, whole, part, times, after]) => !before && !times && !after && /^20[23]\d$/.test(whole) ? 0
        : Number(`${whole.replace(/\D/g, '')}.${part || 0}`) * (TIMES[/** @type {keyof typeof TIMES} */ (times)] || 1) - (less ? 1 : 0));
    const words = amounts.length ? null : text.match(IN_WORDS);
    return words ? (words[1] ? 999 : 1000) : Math.max(0, ...amounts);
};
// A budget that puts a lead in Priority: the CRM asks when the lead is made, the chat when a budget comes later
const HIGH_BUDGET = 1000;
/** @param {unknown} budget */
export const highBudget = (budget) => budgetAmount(budget) >= HIGH_BUDGET;
// test@test.com, a@a.com, name@example.com: addresses nobody reads, so they are not taken as the visitor's email
/** @param {string} e */
export const placeholderEmail = (e) => { const [local, domain = ''] = e.toLowerCase().split('@'); return /^(example\.(com|org|net)|test\.com)$/.test(domain) || local === domain.split('.')[0]; };
// Whether a text holds an address other than this one: then the chat may be somebody else's too, and is not deleted.
// Anything that looks like an address counts, also one EMAIL_RE can't read: a chat kept by mistake can still be deleted
// by hand, and one deleted by mistake is gone. So "bob @ farm.org" and "bob (at) farm.org" count too. Only the addresses
// set aside for examples don't.
const LOOKS = /[^\s@<>()",;:]+@[^\s@<>()",;:]+/g, SPACED = /[^\s@<>()",;:]+(?:\s+@\s*|@\s+)[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}(?![^\s<>()",;:]*@)/g;
/** @param {unknown} text @param {string} address */
export function holdsOther(text, address) {
    const email = plainAddresses(address).toLowerCase(), t = plainAddresses(text).toLowerCase().replace(/＠|\s*[([{<]\s*at\s*[)\]}>]\s*|@{2,}/g, '@');
    return [...(t.match(LOOKS) || []), ...(t.match(SPACED) || []).map((e) => e.replace(/\s+/g, ''))].map((e) => e.replace(/^['‘’“”*[{]+|['‘’“”*\]}.!?…]+$/g, '')).some((e) => e !== email && !/@(example\.(com|org|net)|test\.com)$/.test(e));
}

// Whether a text holds exactly this address, and not a longer one that has it inside (joann@x.com, ann@x.com.au)
/** @param {unknown} text @param {string} email */
export function hasAddress(text, email) {
    const e = plainAddresses(email).trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}._%+\\-]|[\\p{L}\\p{N}]')${e}(?![\\p{L}\\p{N}_]|[.\\-]+[\\p{L}\\p{N}])`, 'u').test(plainAddresses(text).toLowerCase());
}
