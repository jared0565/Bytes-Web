// The dashboard's model pickers: how a <select> of AI models is filled.
// A module, so the tests import it. modules.js hands these functions to main.js, which is a plain script
// and holds the live model list: it passes that list in as `catalog`.
import { formatPrice } from './model-prices.js';

// Fills a model <select> with "Default" + one optgroup per provider, in catalog order. OpenRouter's
// models get one group per vendor ("OpenRouter: Anthropic"), since it lists every vendor's current lines.
// Every model picker in the dashboard is built here, so they all read the same; `models` is the list a
// picker offers, which is shorter for a fallback.
export function fillModelSelect(catalog, select, savedValue, models = catalog.models) {
    const def = catalog.models.find(m => m.id === catalog.defaultModel);
    select.innerHTML = '';
    select.appendChild(new Option(`Default: ${def ? def.name : catalog.defaultModel}`, ''));
    const groups = new Map();
    for (const m of models) {
        const group = m.vendorName ? `${m.providerName}: ${m.vendorName}` : m.providerName;
        if (!groups.has(group)) {
            const og = document.createElement('optgroup');
            og.label = group;
            groups.set(group, og);
            select.appendChild(og);
        }
        // The group already names the vendor, so "Anthropic: Claude Haiku 5.5" is shown as "Claude Haiku 5.5"
        const name = m.vendorName && m.name.startsWith(m.vendorName + ': ') ? m.name.slice(m.vendorName.length + 2) : m.name;
        const label = `${name}: ${formatPrice(m.inputPrice)} in / ${formatPrice(m.outputPrice)} out per 1M tokens${m.priceUnverified ? ' (price not verified)' : m.priceStale ? ' (price not checked recently)' : ''}${m.available ? '' : ' (no API key)'}`;
        const opt = new Option(label, m.id);
        opt.disabled = !m.available;
        groups.get(group).appendChild(opt);
    }
    select.dataset.filled = '1';
    select.dataset.saved = savedValue || '';
    select.value = savedValue || '';
    if (select.value !== (savedValue || '')) {
        // The list only offers the newest model of each line, so a saved one drops out of it over time. Keep it
        // as its own entry: falling back to "Default" here made the next save of the form, for any reason,
        // replace the saved model with the default.
        select.appendChild(new Option(`${savedValue} (no longer listed)`, savedValue));
        select.value = savedValue;
    }
}

// A fallback picker is the same picker with a shorter list: direct supplier models that are not premium.
// Each is shown as the main list shows it, so its price and marks are the same in both places.
export function fillFallbackSelect(catalog, select, saved, builtIn) {
    const direct = (catalog.fallbackModels || []).map(f => catalog.models.find(x => x.id === f.id) || f);
    fillModelSelect(catalog, select, saved, direct);
    select.options[0].textContent = builtIn;
}
