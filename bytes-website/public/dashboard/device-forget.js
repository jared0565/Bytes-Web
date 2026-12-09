// "Forget this device": a 30-day 2FA trust ("Don't ask for 2FA on this device for 30 days"),
// forgotten from the avatar menu ("Forget this device and log out") or from the login screen ("Forget this
// device"). The trust is the token this browser stores (bytes_device_trust) and nothing else; the server
// deletes its record on POST /api/auth/logout with { forgetDevice: true, trustToken }.
//
// The page says "forgotten" only when the server replied forgotten: true. Any other reply (an older
// server's plain { success: true }, an error, no connection) changes nothing here: the token and the
// session stay, nothing reloads, and the failure is said where it can be seen.
// A module, so the tests import it. main.js calls makeDeviceForget (handed over by modules.js) with the
// pieces of the page this code uses.
const TRUST_KEY = 'bytes_device_trust';
const FLAG_KEY = 'device_forgotten';
const NOTICE_TITLE = 'Device forgotten';
const NOTICE_TEXT = 'This device was forgotten. If two-factor authentication is on, your next sign-in will ask for your code.'; // true whether 2FA is on or off
const FAILED = 'This device could not be forgotten. Check your connection and try again.';

export function makeDeviceForget(page) {
    const { document, localStorage, sessionStorage, location, apiFetch, API_BASE, showLoginNotice, loginError, getRole } = page;
    const el = (id) => document.getElementById(id);

    const hasTrust = () => !!localStorage.getItem(TRUST_KEY);

    // One request at a time: a second press while one is on its way gets the same answer
    let pending = null;
    function forget() {
        if (pending) return pending;
        pending = (async () => {
            try {
                const res = await apiFetch(`${API_BASE}/api/auth/logout`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ forgetDevice: true, trustToken: localStorage.getItem(TRUST_KEY) || '' }),
                });
                const data = await res.json().catch(() => ({}));
                return !!(res.ok && data && data.forgotten === true);
            } catch {
                return false;
            }
        })().finally(() => { pending = null; });
        return pending;
    }

    // Avatar menu (and the Account page's same button): forget, and log out. The reload lands on the login
    // screen, which shows the notice.
    function wireMenuItem(id = 'dd-forget-device') {
        const item = el(id);
        const loggedOut = () => {
            for (const k of [TRUST_KEY, 'bytes_session_jwt', 'agency_user_role']) localStorage.removeItem(k);
            sessionStorage.setItem(FLAG_KEY, '1');
            location.reload();
        };
        item.addEventListener('click', async () => {
            if (pending) return;
            // No token: another tab has already forgotten this device (and ended the session). Nothing to ask.
            if (!hasTrust()) return loggedOut();
            const status = el('device-forget-status');
            status.hidden = true;
            item.disabled = true;
            item.setAttribute('aria-busy', 'true');
            const ok = await forget();
            if (ok) return loggedOut();
            item.disabled = false;
            item.removeAttribute('aria-busy');
            // Under the page header: the menu closes on any click, so a message in it would not be seen
            status.textContent = FAILED;
            status.hidden = false;
            el('user-avatar-btn').focus();
        });
    }

    // Login screen: forget only (there is no session to end)
    function wireLoginButton() {
        const btn = el('login-forget-device');
        btn.hidden = !hasTrust();
        const forgotten = () => {
            localStorage.removeItem(TRUST_KEY);
            btn.hidden = true;
            loginError.innerText = '';
            showLoginNotice(NOTICE_TITLE, NOTICE_TEXT);
        };
        btn.addEventListener('click', async () => {
            if (pending) return;
            // No token: another tab has already forgotten this device. Nothing to ask.
            if (!hasTrust()) return forgotten();
            btn.disabled = true;
            btn.setAttribute('aria-busy', 'true');
            const ok = await forget();
            btn.disabled = false;
            btn.removeAttribute('aria-busy');
            if (ok) return forgotten();
            loginError.innerText = FAILED;
        });
    }

    // After the menu's forget-and-reload: the notice, once
    function showForgottenNotice() {
        if (sessionStorage.getItem(FLAG_KEY) !== '1') return;
        sessionStorage.removeItem(FLAG_KEY);
        showLoginNotice(NOTICE_TITLE, NOTICE_TEXT);
    }

    // Shown to anyone (admin or client) whose stored trust the server confirms is current for them. A token
    // the server no longer honours (the authenticator changed since, or it is another account's) shows nothing.
    async function syncMenuItem() {
        const item = el('dd-forget-device');
        item.hidden = true;
        if (!hasTrust()) return;
        try {
            const res = await apiFetch(`${API_BASE}/api/account/device-status`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ trustToken: localStorage.getItem(TRUST_KEY) || '' }),
            });
            const data = await res.json().catch(() => ({}));
            item.hidden = !(res.ok && data && data.trustedForMe === true);
        } catch { item.hidden = true; }
    }

    return { hasTrust, forget, wireMenuItem, wireLoginButton, showForgottenNotice, syncMenuItem };
}
