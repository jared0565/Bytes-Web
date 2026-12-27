// Deleting a lead (from its details on the Leads page), and "Find a person" on Chat Logs: every lead and chat of one
// client that holds an email address, to read and to delete one by one. Nothing is deleted without a person choosing it.
// A module, so the tests import it. main.js calls makeFindPerson (handed over by modules.js) with the pieces of the page it uses.
const count = (n, word) => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;
// "Visitor" is what a lead with no name is called on the page, not a name
const named = (l) => (l.name && !/^visitor$/i.test(l.name.trim()) ? l.name.trim() : l.email || 'this lead');

// Two people can have the same name, so the question gives the address too
export const deleteQuestion = (l) => l.locked ? `Delete the locked lead of ${named(l)}${l.email && named(l) !== l.email ? ` (${l.email})` : ''}${l.hasChat ? ' and its chat' : ''}? This can't be undone.`
    : `Delete ${named(l)}${l.email && named(l) !== l.email ? ` (${l.email})` : ''}, their emails${l.session_id || l.hasChat ? ', files and chat' : ' and files'}? This can't be undone.`;

// What went, in the server's own terms, and what still holds the address. It never says that everything is gone:
// a chat can hold somebody's name or phone number without their address.
// An admin's note is about one client only, and says so.
export function deletedText(a, l, admin = false) {
    const who = named(l), out = [], of = admin ? ' of this client' : '';
    if (l.locked) out.push(`${who} was deleted${a.chat === 'deleted' ? ', with their chat' : ''}.`); // it had no emails or files
    else if (a.chat === 'deleted') out.push(`${who} was deleted, with their emails, files and chat.`);
    else if (a.chat) out.push(`${who} was deleted, with their emails and files.`);
    else return `${who} was deleted.`;
    if (a.chat === 'kept') out.push(a.why === 'other-address' ? "Their chat was kept, because it seems to hold another email address, which may be somebody else's." : 'Their chat was kept.');
    if (!l.email) return out.join(' ');
    if (a.otherLeads == null || a.otherChats == null) out.push(`We couldn't check whether other leads or chats hold ${l.email}.`);
    else if (a.otherLeads + a.otherChats === 0) out.push(`No other lead or chat${of} holds ${l.email}${a.near ? `, but ${a.near} hold${a.near === 1 ? 's' : ''} something close to it` : ''}.`);
    else out.push(`${[a.otherLeads && count(a.otherLeads, 'lead'), a.otherChats && count(a.otherChats, 'chat')].filter(Boolean).join(' and ')}${of} still hold${a.otherLeads + a.otherChats === 1 ? 's' : ''} ${l.email}.${a.near ? ` ${a.near} more hold${a.near === 1 ? 's' : ''} something close to it.` : ''}`);
    return out.join(' ');
}

export function makeFindPerson(page) {
    const { document, apiFetch, API_BASE, escapeHtml, isAdmin, clients, confirm, openLead, onLeadGone, onChatGone, showLogs } = page;
    const el = (id) => document.getElementById(id);
    let asked = 0, found = null, left = null; // found: what is on the page, and whose it is. left: whom the note is about
    const when = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

    async function send(path, options) {
        const res = await apiFetch(`${API_BASE}${path}`, options);
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(d.error || `HTTP ${res.status}`), { status: res.status });
        return d;
    }

    // Asks, deletes, and leaves a note above the leads. False when the person says no; a failure is thrown
    async function deleteLead(l) {
        if (!confirm(deleteQuestion(l))) return false;
        const a = await send(`/api/leads/${l.id}?chat=1`, { method: 'DELETE' });
        const rest = l.email && (a.otherLeads == null || a.otherChats == null ? !!a.chat : a.otherLeads + a.otherChats + (a.near || 0) > 0);
        left = { email: l.email, clientId: l.client_id };
        el('ld-deleted').innerHTML = `<span>${escapeHtml(deletedText(a, l, isAdmin()))}</span>${rest ? '<button type="button" class="cl-btn" data-fp-find>Find them</button>' : ''}<button type="button" class="cl-btn" data-fp-dismiss>Dismiss</button>`;
        el('ld-deleted').hidden = false;
        onLeadGone(l.id);
        found && (found.note = deletedText(a, l, isAdmin()));
        return true;
    }

    const chip = (label) => ` <span class="cl-chip">${label}</span>`;
    const CLOSE = 'Close to the address';
    const leadOf = (x, leads) => { const l = leads.find(y => y.id === x.leadId); return l && (l.name && l.email ? `${l.name} (${l.email})` : l.name || l.email || 'unnamed'); };
    function show(d) {
        const lead = (l) => `<li class="fp-item">
            <div class="fp-line"><div><strong>${escapeHtml(l.name || (l.locked ? 'Locked lead' : 'Unnamed lead'))}</strong>${l.locked ? chip("Over your plan's limit") : ''}${l.own ? '' : chip(l.byChat ? 'Made by a chat below' : l.near ? CLOSE : 'Mentions the address')}
                <div class="fp-meta">${[l.email, l.service, when(l.timestamp)].filter(Boolean).map(escapeHtml).join(' · ')}</div></div>
            ${l.locked ? '' : `<button type="button" class="cl-btn" data-fp-open="${l.id}">Open in Leads</button> `}<button type="button" class="cl-btn ld-danger" data-fp-lead="${l.id}">Delete lead</button></div>
            ${l.summary ? `<p class="fp-meta">${escapeHtml(l.summary)}</p>` : ''}</li>`;
        const chat = (x) => {
            const from = leadOf(x, d.leads);
            return `<li class="fp-item"><div class="fp-line"><details><summary>${when(x.start)} · ${count(x.messages.length, 'message')}${from ? ` · made the lead ${escapeHtml(from)}` : ''}${x.near ? chip(CLOSE) : ''}</summary>
                <ol class="cl-msgs">${x.messages.map(m => `${m.user ? `<li class="cl-msg cl-msg-user"><span class="cl-bubble">${escapeHtml(m.user)}</span></li>` : ''}${m.bot ? `<li class="cl-msg cl-msg-bot"><span class="cl-bubble">${escapeHtml(m.bot)}</span></li>` : ''}`).join('')}</ol></details>
            <button type="button" class="cl-btn ld-danger" data-fp-chat="${escapeHtml(x.id)}">Delete chat</button></div></li>`;
        };
        el('fp-results').innerHTML = [[d.leads, 'lead', lead], [d.chats, 'chat', chat]].filter(([list]) => list.length)
            .map(([list, word, row]) => `<h4>${count(list.length, word)}</h4><ul class="fp-list">${list.map(row).join('')}</ul>`).join('');
    }

    async function search(note = '') {
        const email = el('fp-email').value.trim(), clientId = isAdmin() ? el('fp-client').value : '';
        const mine = ++asked; // an answer that comes after a newer search is dropped
        const say = (t) => { el('fp-status').textContent = [note, t].filter(Boolean).join(' '); };
        found = null;
        el('fp-results').innerHTML = '';
        if (!email) return say('Type an email address.');
        if (isAdmin() && !clientId) return say('Choose a client first.');
        say('Searching…');
        try {
            const d = await send('/api/people/find', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(isAdmin() ? { email, clientId } : { email }) });
            if (mine !== asked) return;
            found = { ...d, clientId };
            show(d);
            const of = isAdmin() ? ' of this client' : '', all = [...d.leads, ...d.chats];
            say(!all.length ? `No lead or chat${of} holds ${email}.`
                : `${all.every(x => x.near) ? `No lead or chat${of} holds exactly ${email}. These hold something close to it, so they may be somebody else's. ` : ''}Read each one before you delete it.${d.more ? ' There are more than this page can show: delete some, then search again.' : ''}`);
        } catch (err) { if (mine === asked) say(`Could not search: ${err.message}`); }
    }

    function open(email = '', clientId = '') {
        if (isAdmin()) {
            const ids = [...new Set([...clients(), clientId])].filter(Boolean).sort();
            el('fp-client').innerHTML = '<option value="">Choose a client</option>' + ids.map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id === 'default' ? 'Bytes website (default)' : id)}</option>`).join('');
            el('fp-client').value = clientId;
        }
        el('fp-client').hidden = !isAdmin();
        el('fp-panel').hidden = false;
        found = null; asked++;
        el('fp-results').innerHTML = ''; el('fp-status').textContent = '';
        el('fp-email').value = email;
        el('fp-email').focus();
        if (email) return search();
    }

    async function choose(e) {
        const button = e.target.closest('button');
        if (!button || !found) return;
        const { fpOpen, fpLead, fpChat } = button.dataset, { clientId } = found;
        if (fpOpen) return openLead(Number(fpOpen));
        const chat = fpChat && found.chats.find(x => x.id === fpChat), lead = fpLead && found.leads.find(l => String(l.id) === fpLead);
        if (!chat && !lead) return;
        button.disabled = true;
        try {
            if (chat) {
                const made = leadOf(chat, found.leads);
                if (!confirm(`Delete this chat of ${count(chat.messages.length, 'message')}?${made ? ` The lead it made, ${made}, stays.` : ''} This can't be undone.`)) return;
                await send(`/api/chats/${encodeURIComponent(chat.id)}?messages=${chat.messages.length}${clientId ? `&clientId=${encodeURIComponent(clientId)}` : ''}`, { method: 'DELETE' });
                onChatGone();
                if (clientId) el('fp-client').value = clientId;
                await search(`The chat was deleted.${made ? ` The lead it made, ${made}, is still there.` : ''}`);
            } else if (await deleteLead({ ...lead, client_id: clientId })) {
                onChatGone();
                if (clientId) el('fp-client').value = clientId;
                await search(found?.note);
            }
        } catch (err) {
            if (err.status === 409) { if (clientId) el('fp-client').value = clientId; await search(err.message); } // shown again, as it is now
            else el('fp-status').textContent = `Could not delete: ${err.message}`;
        }
        finally { button.disabled = false; }
    }

    function wire() {
        el('fp-open').addEventListener('click', () => { if (el('fp-panel').hidden) open(); else el('fp-email').focus(); });
        el('fp-close').addEventListener('click', () => { asked++; found = null; el('fp-results').innerHTML = ''; el('fp-status').textContent = ''; el('fp-panel').hidden = true; el('fp-open').focus(); });
        el('fp-form').addEventListener('submit', (e) => { e.preventDefault(); return search(); });
        el('fp-results').addEventListener('click', choose);
        el('ld-deleted').addEventListener('click', noteClick);
    }
    function noteClick(e) {
        if (e.target.closest('[data-fp-find]')) { el('ld-deleted').hidden = true; showLogs(); return open(left.email, left.clientId || ''); }
        if (e.target.closest('[data-fp-dismiss]')) el('ld-deleted').hidden = true;
    }
    return { wire, open, deleteLead };
}
