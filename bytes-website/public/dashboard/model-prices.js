// Prices in the dashboard's model pickers: how a price is written, and the notes shown under a picker.
// A module, so the tests import it. modules.js hands these functions to main.js, which is a plain script.

// Two decimals, or three where the price has a third (OpenRouter lists $0.825): rounding it away showed a price nobody charges
export const formatPrice = (n) => `$${(Number(n) > 0 && Number(n) < 0.1) || Math.abs(Number(n) * 100 - Math.round(Number(n) * 100)) > 1e-6 ? Number(n).toFixed(3) : Number(n).toFixed(2)}`;

// What is worth knowing about a model's price before choosing it, one line each: where the price came
// from (a direct price is read by hand from the supplier's pricing page; `priceStale` means that was
// over 90 days ago), a change the supplier has announced, the dearer price for a very long prompt, and
// OpenRouter's price where it differs. A model that listed itself (`priceUnverified`) has OpenRouter's
// price until someone reads the supplier's page. `warn` lines are shown in the warning colour.
export function modelPriceNotes(m) {
    if (!m) return [];
    if (m.provider === 'openrouter') return [{ text: 'Live OpenRouter price.' }];
    if (m.priceUnverified) return [{ warn: true, text: `Price from OpenRouter. Not yet checked on ${m.providerName}'s pricing page.` }];
    const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const pair = (p) => `${formatPrice(p.inputPrice)} in / ${formatPrice(p.outputPrice)} out`;
    const notes = [];
    if (m.priceRead) {
        notes.push(m.priceStale
            ? { warn: true, text: `Price not checked since ${day(m.priceRead)}. It may have changed on ${m.providerName}'s pricing page.` }
            : { text: `Price from ${m.providerName}'s pricing page, read ${day(m.priceRead)}.` });
    }
    if (m.priceChange) {
        const rises = m.priceChange.outputPrice > m.outputPrice || m.priceChange.inputPrice > m.inputPrice;
        notes.push({ warn: true, text: `${rises ? 'Rises' : 'Changes'} to ${pair(m.priceChange)} on ${day(m.priceChange.from)}${m.priceChange.premium && !m.premium ? ', and becomes an AI Plus model' : ''}.` });
    }
    if (m.longPrompt) notes.push({ text: `Prompts over ${Number(m.longPrompt.over).toLocaleString('en-GB')} tokens cost ${pair(m.longPrompt)}.` });
    if (m.routedPrice) notes.push({ text: `OpenRouter lists ${pair(m.routedPrice)} for this model.` });
    return notes;
}

// A saved model the chatbot server now answers with the newer version of its line (the catalog's
// `moves`). The saved setting itself is not changed.
export function modelMoveNote(moves, id) {
    const mv = id && (moves || []).find(x => x.from === id);
    return mv ? { text: `The newer version of this model, ${mv.name}, now answers in its place: ${formatPrice(mv.inputPrice)} in / ${formatPrice(mv.outputPrice)} out per 1M tokens.` } : null;
}
