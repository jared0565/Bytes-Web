// The websites a client's chatbot may be used on (Chatbot page, "Allowed Domains"). A module, so the
// tests import it; main.js calls makeDomainList with the pieces of the page this code uses.
//
// A save replaces the client's whole list, so nothing is sent until the saved list has loaded, and the
// list on the page changes only when the server says the save worked.
export function makeDomainList(page) {
    const { document, API_BASE, apiFetch, escapeHtml, isLoaded, loadChatbotStatus, showUpgradeModal } = page;
    let saving = false;

    function say(text, color) {
        const status = document.getElementById('dash-domains-status');
        status.textContent = text;
        status.style.color = color;
    }

    function renderDomainList(domains, maxDomains) {
        const list = document.getElementById('dash-domain-list');
        const countEl = document.getElementById('dash-domain-count');
        const limitEl = document.getElementById('dash-domain-limit');
        if (!list) return;

        const loaded = isLoaded();
        for (const id of ['dash-new-domain', 'dash-add-domain-btn']) {
            const control = document.getElementById(id);
            control.disabled = !loaded;
            control.style.opacity = loaded ? '' : '0.5';
        }
        if (countEl) countEl.textContent = loaded ? domains.length : '–';
        if (limitEl) limitEl.textContent = !loaded ? '–' : maxDomains === -1 ? '∞' : maxDomains;

        list.innerHTML = '';
        if (!loaded) {
            list.innerHTML = '<p style="color:var(--text-secondary);font-size:0.82rem;margin:0;">Your websites have not loaded.</p>';
            return;
        }
        if (domains.length === 0) {
            list.innerHTML = '<p style="color:#f59e0b;font-size:0.82rem;margin:0;"><strong>Add your website to go live.</strong> Until then the chatbot answers only in this dashboard\'s preview.</p>';
            return;
        }
        domains.forEach((domain, i) => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:0.75rem;background:rgba(0,0,0,0.25);border-radius:10px;padding:0.55rem 1rem;';
            row.innerHTML = `<span style="flex:1;font-size:0.85rem;color:#e2e8f0;">${escapeHtml(domain)}</span>
            <button data-index="${i}" class="domain-remove-btn" aria-label="Remove ${escapeHtml(domain)}" style="background:none;border:none;color:#f87171;cursor:pointer;font-size:0.8rem;padding:0.15rem 0.4rem;border-radius:4px;" title="Remove">✕</button>`;
            list.appendChild(row);
        });
        list.querySelectorAll('.domain-remove-btn').forEach(btn => {
            btn.addEventListener('click', () => removeDomain(domains[parseInt(btn.dataset.index, 10)]));
        });
    }

    const redraw = () => renderDomainList(page.installationData.allowedDomains || [], page.installationData.maxDomains);

    // Domains save as soon as they're added or removed. Resolves to true when the list was saved.
    async function saveDomains(next, doneMsg) {
        if (saving) return false; // one at a time: a second list built from the old one would undo the first
        saving = true;
        say('Saving…', 'var(--text-secondary)');
        try {
            const res = await apiFetch(`${API_BASE}/api/installations`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ allowedDomains: next }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            page.installationData.allowedDomains = data.allowedDomains;
            redraw();
            say(`✓ ${doneMsg} Saved.`, 'var(--success)');
            loadChatbotStatus();
            return true;
        } catch (err) {
            say(`${err.message || 'Network error.'} Not saved; showing your saved list.`, 'var(--error)');
            try { const r = await apiFetch(`${API_BASE}/api/installations`); if (r.ok) page.installationData = await r.json(); } catch (_) { /* the list from before is still right */ }
            redraw();
            return false;
        } finally { saving = false; }
    }

    async function removeDomain(domain) {
        if (!isLoaded()) return;
        const at = page.installationData.allowedDomains.indexOf(domain);
        const left = page.installationData.allowedDomains.filter(d => d !== domain);
        if (!await saveDomains(left, left.length ? `Removed ${domain}.` : `Removed ${domain}. Your chatbot no longer answers on any website.`)) return;
        // It is live at once, so a slip can be put right at once. The next message here takes the button away
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.className = 'cl-btn';
        undo.style.margin = '0.35rem 0 0 0.6rem';
        undo.textContent = 'Undo';
        undo.addEventListener('click', () => {
            const now = page.installationData.allowedDomains;
            return saveDomains([...now.slice(0, at), domain, ...now.slice(at)], `${domain} is back.`);
        });
        document.getElementById('dash-domains-status').append(undo);
    }

    async function addDomain() {
        const input = document.getElementById('dash-new-domain');
        let val = input.value.trim().toLowerCase();
        if (!val || !isLoaded()) return;
        // Accept pasted URLs: https://www.site.com/page → www.site.com
        val = val.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '');
        const domainRe = /^(\*\.)?[a-zA-Z0-9][a-zA-Z0-9\-\.]{0,252}[a-zA-Z0-9]$/;
        if (!domainRe.test(val)) return say('Invalid domain format.', '#f87171');
        const { maxDomains, allowedDomains } = page.installationData;
        if (maxDomains !== -1 && allowedDomains.length >= maxDomains) {
            // The top plan has no upgrade to offer: say what the limit is
            if (page.installationData.plan === 'enterprise') return say(`Your plan allows up to ${maxDomains} websites. Remove one to add another.`, '#f59e0b');
            showUpgradeModal('more_domains');
            return;
        }
        if (allowedDomains.includes(val)) return say('Domain already in list.', '#f59e0b');
        if (await saveDomains([...allowedDomains, val], `Added ${val}.`)) input.value = '';
    }

    function wireDomainList() {
        document.getElementById('dash-add-domain-btn').addEventListener('click', addDomain);
        document.getElementById('dash-new-domain').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); return addDomain(); }
        });
    }

    return { removeDomain, renderDomainList, wireDomainList };
}
