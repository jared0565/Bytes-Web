// Resetting a client's two-factor authentication (account settings PR 2). An admin asks from the client
// drawer in Manage Clients, with their own code; nothing changes until the client answers the emailed link.
// The link page only asks the server what the link is when it opens (mail scanners open links), and
// changes something only when the client presses one of its two buttons.

const OFFLINE = 'Could not reach our servers. Check your connection and try again.';
const LINK_GONE = 'This link has expired or was already used.';
const RESET_LABEL = {
    pending: 'Reset requested, waiting for the client',
    approved: 'Reset approved by the client',
    declined: 'Reset declined by the client',
    expired: 'Reset request expired',
};

const post = (call, url, body) => call(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function reply(call, url, body) {
    const res = await post(call, url, body);
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

// The drawer's "Two-factor auth" block. page: { document, apiFetch, API_BASE }
export function makeResetRequest(page) {
    const el = (id) => page.document.getElementById(id);
    let client = null;
    let wired = false;
    const inFlight = new Set(); // the ids of clients whose reset request is still out

    function stateText(c) {
        const label = RESET_LABEL[c.reset?.status];
        return `${c.twoFactorOn ? 'On' : 'Off'}${label ? ` · ${label}` : ''}`;
    }
    function render() {
        el('mc-2fa-state').textContent = stateText(client);
        el('mc-2fa-reset').hidden = !client.twoFactorOn;
    }
    function wire() {
        if (wired) return;
        wired = true;
        el('mc-2fa-reset').addEventListener('click', () => {
            el('mc-2fa-msg').textContent = '';
            el('mc-2fa-code').value = '';
            el('mc-2fa-form').hidden = false;
            el('mc-2fa-code').focus();
        });
        el('mc-2fa-send').addEventListener('click', send);
        // Enter in the code sends, as the button does
        el('mc-2fa-code').addEventListener('keydown', (e) => { if (e.key !== 'Enter') return undefined; e.preventDefault(); return send(); });
    }
    async function send() {
        if (!client) return;
        const button = el('mc-2fa-send');
        if (button.disabled) return; // one request per press: a second one would spend another code
        // The client this request is for, by id: the admin may open another one while it is out (it waits for
        // the email), and its reply must not land there. The same client opened again is a new object (the
        // list reloads), and the reply still belongs to it
        const id = client.clientId;
        const open = () => client?.clientId === id;
        el('mc-2fa-msg').textContent = '';
        button.disabled = true;
        inFlight.add(id);
        try {
            const r = await reply(page.apiFetch, `${page.API_BASE}/api/admin/clients/${encodeURIComponent(id)}/2fa-reset`, { code: el('mc-2fa-code').value.trim() });
            if (!open()) return;
            if (!r.ok) { el('mc-2fa-msg').textContent = r.data.error || OFFLINE; return; }
            client.reset = { status: 'pending', at: Date.now() };
            el('mc-2fa-form').hidden = true;
            el('mc-2fa-code').value = '';
            render();
            // A reply from before the server said how many were sent means all of them were
            const owners = r.data.owners || 1, sent = r.data.sent ?? owners, failed = owners - sent;
            el('mc-2fa-msg').textContent = failed > 0
                ? `Sent to ${sent} of ${owners} owners. The other ${failed === 1 ? 'email' : `${failed} emails`} could not be sent; try again later.`
                : 'Sent. The client was emailed a link and has 24 hours to approve or decline.';
        } catch {
            if (open()) el('mc-2fa-msg').textContent = OFFLINE;
        } finally {
            inFlight.delete(id);
            if (open()) button.disabled = false;
        }
    }

    // client: the /api/admin/clients entry, or null for a client being added (no block then)
    function show(c) {
        wire();
        client = c || null;
        el('mc-2fa').hidden = !client;
        el('mc-2fa-form').hidden = true;
        el('mc-2fa-code').value = '';
        el('mc-2fa-msg').textContent = '';
        // A request still out for another client does not block this one; one still out for this client does
        // (a second request would spend another of the admin's codes)
        el('mc-2fa-send').disabled = !!client && inFlight.has(client.clientId);
        if (client) render();
    }
    return { show };
}

// The page an emailed link opens. page: { document, fetch, API_BASE, history, location }
export function makeResetDecision(page) {
    const el = (id) => page.document.getElementById(id);
    let token = '';
    let done = false;
    let busy = false;

    function buttons(shown) {
        for (const id of ['twofa-reset-approve', 'twofa-reset-decline']) { el(id).hidden = !shown; el(id).disabled = false; }
    }
    function finish(text) {
        done = true;
        buttons(false);
        el('twofa-reset-result').textContent = text;
    }
    async function decide(decision) {
        if (done || busy) return;
        busy = true;
        for (const id of ['twofa-reset-approve', 'twofa-reset-decline']) el(id).disabled = true;
        el('twofa-reset-result').textContent = '';
        try {
            const r = await reply(page.fetch, `${page.API_BASE}/api/2fa-reset/decide`, { token, decision });
            if (!r.ok) {
                if (r.status === 404) finish(r.data.error || LINK_GONE);
                else { buttons(true); el('twofa-reset-result').textContent = r.data.error || OFFLINE; }
                return;
            }
            finish(r.data.status === 'approved'
                ? 'Done. You can now sign in without a code. Turn two-factor auth on again from Account settings.'
                : "Nothing was changed: your two-factor authentication is still on. Since you didn't ask for this, consider changing your Google or LinkedIn password.");
        } catch {
            buttons(true);
            el('twofa-reset-result').textContent = OFFLINE;
        } finally {
            busy = false;
        }
    }
    el('twofa-reset-approve').addEventListener('click', () => decide('approve'));
    el('twofa-reset-decline').addEventListener('click', () => decide('decline'));

    // Opening asks what the link is, and nothing else
    async function open(t) {
        token = String(t || '');
        page.history.replaceState(null, '', page.location.pathname); // the token leaves the address bar at once
        el('social-login-section').style.display = 'none';
        el('twofa-reset-section').style.display = 'block';
        el('twofa-reset-text').textContent = '';
        el('twofa-reset-result').textContent = '';
        buttons(false);
        try {
            const r = await reply(page.fetch, `${page.API_BASE}/api/2fa-reset/check`, { token });
            if (!r.ok) { finish(r.status === 404 ? (r.data.error || LINK_GONE) : (r.data.error || OFFLINE)); return; }
            const when = new Date(r.data.requestedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
            el('twofa-reset-text').textContent = `BytesFX asked on ${when} to reset two-factor authentication for ${r.data.companyName || 'your account'}.`;
            buttons(true);
            el('twofa-reset-approve').focus?.();
        } catch {
            // The token has left the address bar, so a reload cannot bring it back: offer the decision anyway
            // (the server still checks the link when a button is pressed)
            el('twofa-reset-text').textContent = 'BytesFX asked to reset two-factor authentication for your account.';
            el('twofa-reset-result').textContent = OFFLINE;
            buttons(true);
        }
    }
    return { open };
}
