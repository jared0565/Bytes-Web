// The note on a client's Leads page about leads over their plan's limits. The server keeps those locked (lockLead in
// crm-api) and says only how many there are. A module, so the tests import it. main.js calls makeLockedNote (handed over
// by modules.js) with the pieces of the page it uses.
const num = (n) => Number(n).toLocaleString('en-GB');

export function lockedText({ count, perDay, contacts, keptDays }) {
    const one = count === 1;
    return `${num(count)} ${one ? 'lead is' : 'leads are'} locked. Your plan takes up to ${num(perDay)} new leads a day and ${num(contacts)} in total, and ${one ? 'it' : 'these'} came in after that. ${one ? 'It opens' : 'They open'} when you move to a paid plan. If you don't, ${one ? 'it' : 'each one'} is deleted after ${num(keptDays)} days. You can still read the ${one ? 'chat' : 'chats'} in Chat Logs.`;
}

export function makeLockedNote({ document, apiFetch, API_BASE, isAdmin, seePlans, showLogs }) {
    const el = document.getElementById('ld-locked');
    let asked = 0, shown = '';
    el.addEventListener('click', (e) => {
        if (e.target.closest('[data-locked-plans]')) seePlans();
        else if (e.target.closest('[data-locked-logs]')) showLogs();
    });
    // Called once the leads have loaded: that request opens the locked ones after an upgrade. A failed look changes nothing
    async function load() {
        if (isAdmin()) return;
        const mine = ++asked; // an answer that comes after a newer one is dropped
        try {
            const res = await apiFetch(`${API_BASE}/api/leads/locked`);
            if (!res.ok) return;
            const a = await res.json();
            if (mine !== asked) return;
            // Written only when it changed: the leads load again every so often, and a button in use must stay
            const text = a.count ? lockedText(a) : '';
            if (text && text !== shown) el.innerHTML = `<span>${text}</span><button type="button" class="cl-btn" data-locked-plans>See plans</button><button type="button" class="cl-btn" data-locked-logs>Open Chat Logs</button>`;
            shown = text;
            el.hidden = !text;
        } catch (_) { /* the leads themselves have loaded */ }
    }
    return { load };
}
