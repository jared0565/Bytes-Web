// The sign-in screen's "Email me a sign-in link": the notice in the middle of the screen, the form that
// asks for a link, and the page a link opens. A module, so the tests import it. main.js is a plain
// script: it calls makeSigninLink (handed over by modules.js) with the pieces of the page this code uses,
// and the tests call it with stand-ins.
export function makeSigninLink(page) {
    const { document, window, fetch, setTimeout, API_BASE, loginError, loginNonce } = page;

    // A notice in the middle of the sign-in screen, where it is not missed: "Check your email" when a
    // link went out, "Email not sent" when it did not. Returns false when the browser cannot show it,
    // so the caller falls back to a line on the page.
    function showLoginNotice(title, text) {
        const box = document.getElementById('link-sent');
        if (!box || typeof box.showModal !== 'function') return false;
        document.getElementById('link-sent-title').textContent = title;
        document.getElementById('link-sent-text').textContent = text;
        if (!box.open) box.showModal();
        return true;
    }
    // The notice's OK button
    function wireLoginNotice() {
        document.getElementById('link-sent-close')?.addEventListener('click', () => document.getElementById('link-sent').close());
    }

    // --- Sign in with a link sent by email ---
    // For an account made with an email and no Google, Facebook or LinkedIn account. The reply is the
    // same whether or not the address has a chatbot, so the screen cannot be used to find out.
    function wireSigninLinkForm() {
        const form = document.getElementById('email-signin-form');
        const input = document.getElementById('email-signin-input');
        const btn = document.getElementById('email-signin-btn');
        const status = document.getElementById('email-signin-status');
        const say = (msg) => { status.textContent = msg || ''; status.style.display = msg ? 'block' : 'none'; };
        const label = (text) => { (btn.querySelector('span') || btn).textContent = text; };
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = input.value.trim();
            loginError.innerText = '';
            say('');
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { loginError.innerText = 'Enter your email address.'; input.focus(); return; }
            btn.disabled = true;
            label('Sending…');
            try {
                const res = await fetch(`${API_BASE}/api/auth/email-link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
                if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'We could not send the email. Please try again.');
                // An address with no chatbot is emailed too, to say so: the words fit both, and do not tell which
                const sent = `We are emailing ${email}. If this address has a chatbot, the email has your sign-in link (it works once and lasts 15 minutes). If not, it says what to do next. Nothing in a few minutes? Look in your spam folder, and check this is the address you signed up with.`;
                if (!showLoginNotice('Check your email', sent)) say(sent);
                label('Send again');
                setTimeout(() => { btn.disabled = false; }, 20000);
            } catch (err) {
                const why = err.message === 'Failed to fetch' ? 'Could not reach our servers. Check your connection and try again.' : err.message;
                if (!showLoginNotice('Email not sent', why)) loginError.innerText = why;
                label('Email me a sign-in link');
                btn.disabled = false;
            }
        });
    }

    // The page was opened from the link in a sign-in email. Nothing is used up until the button is
    // pressed: a mail scanner that opens every link must not spend it.
    async function showEmailSignin(token) {
        const social = document.getElementById('social-login-section');
        const section = document.getElementById('email-signin-section');
        // A link that does not work is told in the notice in the middle of the screen, where it is not
        // missed, and the sign-in options come back to ask for a new one. A browser that cannot show the
        // notice gets the line under them.
        const back = (title, msg, line = msg) => {
            section.style.display = 'none';
            social.style.display = 'block';
            if (!showLoginNotice(title, msg)) loginError.innerText = line;
        };
        const expired = () => back('This link has expired',
            'Sign-in links work once and last 15 minutes. Enter your email address below and choose "Email me a sign-in link" to get a new one.',
            'This sign-in link has expired or was already used. Ask for a new one below.');
        social.style.display = 'none';
        let link;
        try {
            const res = await fetch(`${API_BASE}/api/email-link/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
            if (!res.ok) return expired();
            link = await res.json();
        } catch (_) { return back('Could not sign in', 'Could not reach our servers. Check your connection and open the link again.'); }
        // A sign-up link belongs on the onboarding page
        if (link.kind !== 'signin') { window.location.replace(`/onboarding/?email_token=${encodeURIComponent(token)}`); return; }

        document.getElementById('email-signin-text').textContent = `Sign in as ${link.email}.`;
        section.style.display = 'block';
        const btn = document.getElementById('email-signin-confirm');
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            btn.textContent = 'Signing in…';
            try {
                // A remembered device skips the 2FA code, as it does for Google and LinkedIn (read with care:
                // a page without storage still signs in)
                const trustToken = page.localStorage?.getItem('bytes_device_trust') || '';
                const res = await fetch(`${API_BASE}/api/auth/email-signin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, nonce: loginNonce(true), trustToken }) });
                const data = await res.json().catch(() => ({}));
                // With 2FA on, the code screen comes next (the link is spent; the code finishes the sign-in)
                if (res.ok && data.step === 'verify-2fa' && data.pid && typeof page.showVerify === 'function') {
                    section.style.display = 'none';
                    page.showVerify(data.pid);
                    return;
                }
                // 401: the link was used up or its owner has no chatbot any more
                if (res.status === 401 || (!data.sessionGrant && !data.error)) return expired();
                if (!res.ok || !data.sessionGrant) return back('Could not sign in', data.error);
                // The same last step as any other sign-in: the grant becomes this browser's session
                window.location.replace(`${window.location.pathname}?session_grant=${encodeURIComponent(data.sessionGrant)}`);
            } catch (_) {
                // The link was not used: the button stays, to try again
                btn.disabled = false;
                btn.textContent = 'Sign in to my dashboard';
                const why = 'Could not reach our servers. Check your connection and try again.';
                if (!showLoginNotice('Could not sign in', why)) loginError.innerText = why;
            }
        });
        btn.focus();
    }

    return { showLoginNotice, wireLoginNotice, wireSigninLinkForm, showEmailSignin };
}
