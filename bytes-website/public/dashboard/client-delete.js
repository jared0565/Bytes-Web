// Manage Clients: delete a client, after their ID is typed to confirm. What the page says must be what happened, so a
// deletion that stopped half-way is not "Not deleted", and with no clear answer it doesn't guess. A module, so the
// tests import it. main.js calls makeClientDelete (handed over by modules.js) with the pieces of the page it uses.

// The mark in the client list for a deletion that stopped half-way (see DELETE /api/admin/clients/:id)
export function mcUnfinishedChip(c) {
    return c.unfinished ? ' <span class="ld-chip mc-chip-warn" title="Some of their data is still here. Open the client and delete them again.">Deletion not finished</span>' : '';
}

// openId: the client in the open drawer. deleted: closes the drawer. reload: loads the list again (true keeps the drawer)
export function makeClientDelete({ document, apiFetch, API_BASE, openId, deleted, reload }) {
    const el = (id) => document.getElementById(id);
    function mcDangerReset(cid) {
        if (!el('mc-danger')) return;
        el('mc-danger').hidden = !cid;
        el('mc-del-id').textContent = cid || '';
        el('mc-del-confirm').value = '';
        el('mc-del-btn').disabled = true;
        el('mc-del-msg').textContent = '';
    }
    // What the server said, or null when it gave no clear answer
    async function ask(cid) {
        try {
            const res = await apiFetch(`${API_BASE}/api/admin/clients/${encodeURIComponent(cid)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: cid }) });
            const said = await res.json();
            return said.success || said.error ? said : null;
        } catch { return null; }
    }
    el('mc-del-confirm')?.addEventListener('input', (e) => { el('mc-del-btn').disabled = e.target.value.trim() !== openId(); });
    el('mc-del-btn')?.addEventListener('click', async () => {
        const cid = openId();
        if (!cid || el('mc-del-confirm').value.trim() !== cid) return;
        el('mc-del-btn').disabled = true;
        el('mc-del-msg').textContent = 'Deleting…';
        const said = await ask(cid);
        if (said?.success) { deleted(); return reload(); }
        el('mc-del-msg').textContent = !said ? 'No clear answer came back, so this client may be deleted, or half deleted. If they are still in the list, delete them again.'
            : said.unfinished ? said.error : `Not deleted: ${said.error}`;
        el('mc-del-btn').disabled = false;
        if (!said || said.unfinished) await reload(true);
    });
    return { mcDangerReset };
}
