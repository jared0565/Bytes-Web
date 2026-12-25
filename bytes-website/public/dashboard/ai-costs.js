// Manage Clients, "AI cost": what AI cost in one month, by client and by model (GET /api/admin/ai-costs). Every amount
// on the page is added up here from the same rows, so the total is always the sum of what is listed.
// A module, so the tests import it. main.js calls makeAiCosts (handed over by modules.js) with the pieces of the page it uses.
const KINDS = [['chat', 'Chat replies'], ['lead', 'Chat details'], ['email', 'Emails and proposals'], ['test', 'Model tests']];
const HELP = { chat: 'answers to visitors', lead: "reading a visitor's details from a chat", email: 'written and read', test: 'before a model is used' };

// A month's cost can be a fraction of a cent: below a dollar three decimals, and never shown as nothing when it is something
export function formatCost(n) {
    if (n > 0 && n < 0.001) return 'under $0.001';
    const places = n > 0 && n < 1 ? 3 : 2;
    return `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}
const whole = (n) => Number(n || 0).toLocaleString('en-US');
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayName = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export function makeAiCosts(page) {
    const { document, apiFetch, API_BASE, escapeHtml, nameOf } = page;
    const el = (id) => document.getElementById(id);
    let chosen = '', current = '', asked = 0, wired = false;

    // Rows added up by `key`, dearest first
    function groups(rows, key) {
        const by = new Map();
        for (const r of rows) {
            const g = by.get(key(r)) || { key: key(r), calls: 0, cost: 0, unpriced: 0, kinds: {} };
            g.calls += r.calls; g.cost += r.cost; g.unpriced += r.unpriced;
            g.kinds[r.kind] = (g.kinds[r.kind] || 0) + r.cost;
            by.set(g.key, g);
        }
        return [...by.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls);
    }
    function clientCell(id) {
        const fixed = { default: 'BytesFX website', '': 'Not known', '(deleted)': 'Deleted clients' }[id];
        const name = fixed || nameOf(id);
        return `<div class="mc-name">${escapeHtml(name || id)}</div>${!fixed && name ? `<div class="mc-sub"><code>${escapeHtml(id)}</code></div>` : ''}`;
    }
    const cost = (g) => `<strong>${formatCost(g.cost)}</strong>${g.unpriced ? `<div class="mc-sub">${whole(g.unpriced)} with no known price</div>` : ''}`;

    function show(d) {
        const all = groups(d.rows, () => 'all')[0] || { calls: 0, cost: 0, unpriced: 0, kinds: {} };
        const tile = (label, value, help) => `<div class="cl-stat"><span class="cl-stat-label">${label}</span> <span class="cl-stat-num">${value}</span> <span class="cl-stat-help">${help}</span></div>`;
        el('ac-stats').innerHTML = tile('AI cost', formatCost(all.cost), `${whole(all.calls)} AI call${all.calls === 1 ? '' : 's'}`)
            + KINDS.map(([k, label]) => tile(label, formatCost(all.kinds[k] || 0), HELP[k])).join('');
        el('ac-body').innerHTML = groups(d.rows, r => r.clientId).map(g => `<tr>
            <td data-label="Client">${clientCell(g.key)}</td> <td data-label="AI calls" class="num">${whole(g.calls)}</td>
            ${KINDS.map(([k, label]) => `<td data-label="${label}" class="num">${formatCost(g.kinds[k] || 0)}</td>`).join(' ')}
            <td data-label="Total" class="num">${cost(g)}</td></tr>`).join('') || '<tr><td colspan="7" class="mc-empty">No AI calls counted in this month.</td></tr>';
        el('ac-models').innerHTML = groups(d.rows, r => r.model).map(g => {
            const routed = g.key.startsWith('openrouter:');
            return `<tr><td data-label="Client"><div class="mc-name">${escapeHtml(routed ? g.key.slice('openrouter:'.length) : g.key)}</div>${routed ? ' <div class="mc-sub">through OpenRouter</div>' : ''}</td>
            <td data-label="AI calls" class="num">${whole(g.calls)}</td> <td data-label="Cost" class="num">${cost(g)}</td></tr>`;
        }).join('') || '<tr><td colspan="3" class="mc-empty">None.</td></tr>';
        el('ac-msg').textContent = [
            d.since && `Counting began on ${dayName(d.since)}.`,
            all.unpriced && `${whole(all.unpriced)} call${all.unpriced === 1 ? ' has' : 's have'} no known price, so ${all.unpriced === 1 ? 'it is' : 'they are'} not in these amounts.`,
        ].filter(Boolean).join(' ');
    }

    async function load() {
        if (!wired) { wired = true; el('ac-month').addEventListener('change', () => { chosen = el('ac-month').value; return load(); }); }
        const mine = ++asked; // an answer that comes after a newer question is dropped
        try {
            const res = await apiFetch(`${API_BASE}/api/admin/ai-costs${chosen ? `?month=${encodeURIComponent(chosen)}` : ''}`);
            const d = await res.json().catch(() => ({}));
            if (mine !== asked) return;
            if (!res.ok || !Array.isArray(d.rows)) throw new Error(d.error || `HTTP ${res.status}`);
            if (!chosen) current = d.month;
            const months = [...new Set([current, d.month, ...d.months])].filter(Boolean).sort().reverse();
            el('ac-month').innerHTML = months.map(m => `<option value="${escapeHtml(m)}"${m === d.month ? ' selected' : ''}>${monthName(m)}</option>`).join('');
            show(d);
        } catch (err) {
            if (mine !== asked) return;
            for (const id of ['ac-stats', 'ac-models']) el(id).innerHTML = '';
            el('ac-msg').textContent = '';
            el('ac-body').innerHTML = `<tr><td colspan="7" class="mc-empty">Could not load AI costs: ${escapeHtml(err.message)}</td></tr>`;
        }
    }
    return { load };
}
