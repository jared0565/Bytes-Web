const API_BASE = 'https://crm-api.bmorris0565.workers.dev';

// Where this sign-up came from: the ad tag on this page's address (track.js brings it along from the
// page the visitor arrived on). Read now: track.js is deferred, so it runs after this script and then
// takes the utm_ tags out of the address bar. Nothing is sent for Do Not Track or Global Privacy
// Control (the API checks as well). A Google, Facebook or LinkedIn sign-in brings this page back
// without the tag, so the tag goes with the sign-in to our server, which keeps it and hands it back.
const optedOut = () => { try { return navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true; } catch { return false; } };
const tagOf = (source, campaign) => {
    source = typeof source === 'string' ? source.slice(0, 60) : '';
    campaign = typeof campaign === 'string' ? campaign.slice(0, 80) : '';
    return { ...(source && { source }), ...(campaign && { campaign }) };
};
const signupTag = (() => {
    try {
        if (optedOut()) return {};
        const q = new URLSearchParams(window.location.search);
        return tagOf(q.get('utm_source') || q.get('ref'), q.get('utm_campaign'));
    } catch { return {}; }
})();

// UI Elements
const slides = document.querySelectorAll('.slide');
const steps = document.querySelectorAll('.step-circle');

// Step 1 Inputs
const inputName = document.getElementById('client-name');
const inputEmail = document.getElementById('client-email');
const next1 = document.getElementById('btn-next-1');

// Step 2 Inputs
const inputCompany = document.getElementById('company-name');
const inputWebsite = document.getElementById('company-website');
// "https://www.shop.com/about" → "shop.com" (the API does the same check)
const siteDomain = (v) => { try { const h = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).hostname.toLowerCase().replace(/^www\./, ''); return h.includes('.') && !/^[\d.]+$/.test(h) ? h : ''; } catch { return ''; } };
const tonePicker = document.getElementById('bot-tone');
tonePicker.addEventListener('click', (e) => {
    const btn = e.target.closest('.tone-option');
    if (!btn) return;
    tonePicker.querySelectorAll('.tone-option').forEach(b => { b.classList.remove('selected'); b.setAttribute('aria-pressed', 'false'); });
    btn.classList.add('selected');
    btn.setAttribute('aria-pressed', 'true');
});
// Pill pickers expose their state to screen readers
document.querySelectorAll('.tone-option').forEach(b => b.setAttribute('aria-pressed', String(b.classList.contains('selected'))));
const next2 = document.getElementById('btn-next-2');
const back2 = document.getElementById('btn-back-2');

// Step 3 Elements
const embedCode = document.getElementById('embed-code');
const copyBtn = document.getElementById('btn-copy');

// Inline errors (replace browser alerts). Pass '' to clear; field gets aria-invalid.
function showError(id, msg, field) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
    document.querySelectorAll('[aria-invalid="true"]').forEach(f => f.removeAttribute('aria-invalid'));
    if (msg && field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
}

// Client IDs must match the API's ^[a-z0-9][a-z0-9-]{2,60}$ — names with accents or
// non-Latin scripts would otherwise produce an invalid (or empty) slug.
function makeClientId(...names) {
    const slug = names.map(n => (n || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, ''))
        .find(Boolean) || 'client';
    return `${slug}-${crypto.randomUUID().split('-')[0]}`;
}

// A plain-language starter prompt with blanks to fill in (no marketing jargon)
function starterPrompt(company, tone) {
    company = company.replace(/[.!?]+$/, '');
    return `You are the friendly assistant for ${company}. Your tone is ${tone.toLowerCase()}.\n\n`
        + `What we do: [one or two sentences about your services].\n`
        + `Who we help: [your ideal customers].\n`
        + `Prices: [starting prices, or "we quote after a short call"].\n\n`
        + `Goals, in order:\n1. Answer questions clearly in 2–3 short sentences.\n`
        + `2. Ask for the visitor's name and email when they show interest.\n`
        + `3. Offer a free consultation and confirm we'll be in touch.\n\n`
        + `Rules: only discuss ${company} and its services; never invent prices or promises; if unsure, offer to have a team member follow up.`;
}

let currentStep = 1;
let setupToken = '';
// What a Google, Facebook or LinkedIn sign-in leaves with this page: the server's proof that the
// email is the visitor's own. A sign-up is refused without it, so an email cannot be typed.
let signupProof = '';
let registrationData = {
    clientId: '',
    name: '',
    email: '',
    company: '',
    tone: ''
};

// --- Social Login Logic ---

// Returns true if the user was redirected (no further init needed)
async function redirectIfAlreadySetUp() {
    try {
        const res = await fetch(`${API_BASE}/api/auth/me`, { credentials: 'include' });
        if (res.ok) {
            const me = await res.json();
            if (me && me.companyName) {
                window.location.href = '/dashboard/';
                return true;
            }
        }
    } catch { /* no session — continue normally */ }
    return false;
}

// Pick up a sign-in that has just come back. Called once at the end of this file, not from a
// page-loaded event: a loader that runs scripts late (Cloudflare's Rocket Loader on the live site)
// starts this file after that event has gone by, and the sign-in would never be picked up.
async function handleSignInReturn() {
    // Auth-aware routing: send returning users straight to the dashboard
    const redirected = await redirectIfAlreadySetUp();
    if (redirected) return;

    const params = new URLSearchParams(window.location.search);
    const socialToken = params.get('social_token');
    const emailToken = params.get('email_token');

    if (emailToken) {
        // Opened from the link in a confirmation email. The token leaves the address bar at once.
        window.history.replaceState({}, '', window.location.pathname);
        await showEmailConfirm(emailToken);
    } else if (socialToken) {
        try {
            // H3: Exchange the opaque token for user info — PII never travels in URL params
            let nonce = '';
            try { nonce = sessionStorage.getItem('login_nonce') || ''; } catch (_) {}
            const res = await fetch(`${API_BASE}/api/auth/exchange?token=${encodeURIComponent(socialToken)}&nonce=${encodeURIComponent(nonce)}`);
            if (!res.ok) throw new Error('Exchange failed');

            const userData = await res.json();
            const { name, email } = userData;
            // The ad tag the server kept while the visitor signed in
            if (!optedOut()) Object.assign(signupTag, tagOf(userData.source, userData.campaign));

            // If this email already has a chatbot, send them to the dashboard to sign in
            if (email) {
                try {
                    const setupRes = await fetch(`${API_BASE}/api/check-setup?email=${encodeURIComponent(email)}`);
                    if (setupRes.ok) {
                        const { hasSetup } = await setupRes.json();
                        if (hasSetup) {
                            window.location.href = '/dashboard/?signin=existing';
                            return;
                        }
                    }
                } catch { /* proceed with onboarding if check fails */ }
            }

            // A sign-in is a shortcut that fills the email in. Every sign-up confirms its email
            // with a link sent to it, whichever account it came from.
            window.history.replaceState({}, '', window.location.pathname);
            if (email) offerEmailLink(email, name);
            else showError('err-1', 'That account did not share an email address. Use another account, or type your email below.');
            return;
        } catch {
            showError('err-1', 'The sign-in did not finish. Please try again.');
        }

        // Remove token from URL so it can't be reused via browser history
        window.history.replaceState({}, '', window.location.pathname);

    } else if (params.get('social_error')) {
        showError('err-1', 'The sign-in was cancelled or did not finish. Please try again.');
        window.history.replaceState({}, '', window.location.pathname);
    }
}

// The email is proven by its confirmed link: keep the proof, show the details form with the email
// filled in, and move on when the name is known too.
function startWithProof({ name, email, signupProof: proof }) {
    signupProof = proof;
    showError('err-1', '');
    document.getElementById('signed-in-details').hidden = false;
    name = name || nameKeptFor(email);
    if (name) inputName.value = name;
    inputEmail.value = email;

    // Nothing above the form to go back to: the email came from the link
    document.getElementById('signin-options').hidden = true;
    document.getElementById('email-confirm').hidden = true;
    document.getElementById('client-email-label').textContent = 'Your confirmed email';
    document.getElementById('email-hint').textContent = 'Your chatbot is linked to this email. You will sign in to your dashboard with it.';
    if (!name) inputName.focus();
    if (name && email) setTimeout(() => { next1.click(); }, 1000);
}

// The name a Google, Facebook or LinkedIn sign-in gave, kept in this browser until the link in the
// email is opened (in another tab, so not in this tab's own storage). Used once, and only for the
// address it came with.
const NAME_KEY = 'ob_signin_name';
function keepName(email, name) {
    try { if (name) localStorage.setItem(NAME_KEY, JSON.stringify({ email: String(email).toLowerCase(), name: String(name).slice(0, 80) })); } catch (_) {}
}
function nameKeptFor(email) {
    try {
        const kept = JSON.parse(localStorage.getItem(NAME_KEY) || 'null');
        localStorage.removeItem(NAME_KEY);
        return kept && kept.email === String(email).toLowerCase() ? kept.name : '';
    } catch (_) { return ''; }
}

// An email registers once. One that was used before, in this form or another, is told so here.
function showUsedNotice(message) {
    document.getElementById('used-notice-text').textContent = message || 'This email address has already been used to create a BytesFX chatbot. It cannot be used to create another.';
    openBox(document.getElementById('used-notice'));
}
document.getElementById('used-notice-close').addEventListener('click', () => {
    closeBox(document.getElementById('used-notice'));
    emailLinkInput.value = '';
    emailLinkInput.focus();
});

// A random value kept in this tab and checked when a sign-in comes back, so someone else's
// sign-in can't be finished in this browser
function freshNonce() {
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
    try { sessionStorage.setItem('login_nonce', nonce); } catch (_) {}
    return nonce;
}

// --- The email link: every sign-up confirms its address with it ---
const emailLinkForm = document.getElementById('email-link-form');
const emailLinkInput = document.getElementById('email-link-input');

// The two notices are dialogs over the page
function openBox(box) { if (typeof box.showModal === 'function') { if (!box.open) box.showModal(); } else box.setAttribute('open', ''); }
function closeBox(box) { if (typeof box.close === 'function') { if (box.open) box.close(); } else box.removeAttribute('open'); }

// "Verify your email": shown in the middle of the screen from the moment a link is asked for. The
// way on is the link in the inbox, so it does not close on Escape or a click outside: only
// "Use a different email" leaves it.
const verifyBox = document.getElementById('verify-notice');
const verifyAgain = document.getElementById('verify-again');
let verifyEmail = '', verifyTimer = 0;
function showVerifyNotice(email, sent) {
    verifyEmail = email;
    document.getElementById('verify-notice-title').textContent = sent ? 'Verify your email' : 'Sending your link';
    document.getElementById('verify-notice-text').textContent = sent
        ? `We sent a link to ${email}. Open it to carry on creating your chatbot. It works once and lasts 1 hour.`
        : `We are sending a link to ${email}.`;
    document.getElementById('verify-notice-more').hidden = !sent;
    // A short wait before another can be asked for
    verifyAgain.disabled = true;
    clearTimeout(verifyTimer);
    if (sent) verifyTimer = setTimeout(() => { verifyAgain.disabled = false; }, 20000);
    openBox(verifyBox);
}
verifyBox.addEventListener('cancel', (e) => e.preventDefault());
verifyAgain.addEventListener('click', () => { if (verifyEmail) sendEmailLink(verifyEmail); });
document.getElementById('verify-change').addEventListener('click', () => {
    closeBox(verifyBox);
    emailLinkInput.value = '';
    emailLinkInput.focus();
});

// Asks our server to send the link, with the notice up while it does
async function sendEmailLink(email) {
    showError('err-1', '');
    showVerifyNotice(email, false);
    try {
        const res = await fetch(`${API_BASE}/api/signup/email-link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, ...signupTag }) });
        if (!res.ok) {
            const refused = await res.json().catch(() => ({}));
            closeBox(verifyBox);
            if (res.status === 409 && refused.used) return showUsedNotice(refused.error);
            return showError('err-1', refused.error || 'We could not send the email. Please try again.', emailLinkInput);
        }
        showVerifyNotice(email, true);
    } catch {
        closeBox(verifyBox);
        showError('err-1', 'Could not reach our servers. Check your connection and try again.', emailLinkInput);
    }
}

// A sign-in gave an email: it is filled in and the link goes out at once, with nothing more to press
function offerEmailLink(email, name) {
    keepName(email, name);
    emailLinkInput.value = email;
    sendEmailLink(email);
}

emailLinkForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = emailLinkInput.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return showError('err-1', 'Enter your email address, e.g. you@yourbusiness.com.', emailLinkInput);
    sendEmailLink(email);
});
// The page was opened from the link in the email. Nothing is used up until the button is pressed:
// a mail scanner that opens every link must not spend it.
async function showEmailConfirm(token) {
    const options = document.getElementById('signin-options');
    const panel = document.getElementById('email-confirm');
    const expired = (msg) => { panel.hidden = true; options.hidden = false; showError('err-1', msg || 'This link has expired or was already used. Enter your email below and we will send a new one.'); };
    options.hidden = true;
    let link;
    try {
        const res = await fetch(`${API_BASE}/api/email-link/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
        if (!res.ok) return expired();
        link = await res.json();
    } catch { return expired('Could not reach our servers. Check your connection and open the link again.'); }
    // A sign-in link belongs on the dashboard
    if (link.kind === 'signin') { window.location.replace(`/dashboard/?email_signin=${encodeURIComponent(token)}`); return; }

    document.getElementById('email-confirm-text').textContent = `Confirm that ${link.email} is your email, and carry on creating your chatbot.`;
    panel.hidden = false;
    const btn = document.getElementById('btn-email-confirm');
    btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Confirming…';
        try {
            const res = await fetch(`${API_BASE}/api/signup/email-confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, nonce: freshNonce() }) });
            const data = await res.json().catch(() => ({}));
            if (res.status === 409 && data.hasSetup) { window.location.href = '/dashboard/?signin=existing'; return; }
            if (res.status === 409 && data.used) { panel.hidden = true; options.hidden = false; return showUsedNotice(data.error); }
            if (!res.ok || !data.signupProof) return expired();
            // The ad tag the visitor first arrived with, kept with the link
            if (!optedOut()) Object.assign(signupTag, tagOf(data.source, data.campaign));
            startWithProof({ name: '', email: data.email, signupProof: data.signupProof });
        } catch { btn.disabled = false; btn.textContent = 'Confirm and continue'; showError('err-1', 'Could not reach our servers. Check your connection and try again.'); }
    });
    btn.focus();
}

// Social button click handlers
document.querySelectorAll('.btn-social[data-provider]').forEach(btn => {
    btn.addEventListener('click', () => {
        const provider = btn.getAttribute('data-provider');
        const nonce = freshNonce();
        // The ad tag goes to our server only (it keeps it for this sign-in); the provider never sees it
        const tag = new URLSearchParams(signupTag).toString();
        window.location.href = `${API_BASE}/api/auth/${encodeURIComponent(provider)}?n=${nonce}${tag ? `&${tag}` : ''}`;
    });
});

// --- Navigation Logic ---
function goToStep(step) {
    slides.forEach(s => s.classList.remove('active'));
    steps.forEach(s => s.classList.remove('active'));

    document.getElementById(`step-${step}`).classList.add('active');

    // Update Progress UI
    for (let i = 1; i <= steps.length; i++) {
        const circle = document.querySelector(`.step-circle[data-step="${i}"]`);
        if (!circle) continue;

        if (i < step) {
            circle.classList.add('completed');
            circle.classList.remove('active');
        } else if (i === step) {
            circle.classList.add('active');
            circle.classList.remove('completed');
        } else {
            circle.classList.remove('active', 'completed');
        }
    }
    currentStep = step;
    // Move focus to the new step's heading for keyboard and screen-reader users
    const h = document.querySelector(`#step-${step} h1`);
    if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// --- Event Listeners ---

// Step 1 -> 2
next1.addEventListener('click', () => {
    // The email is the one confirmed by link (the field is read-only); nothing is typed
    if (!signupProof || !inputEmail.value.trim()) return showError('err-1', 'Confirm your email to start.');
    if (!inputName.value.trim()) return showError('err-1', 'Please enter your name.', inputName);
    showError('err-1', '');

    registrationData.name = inputName.value.trim();
    registrationData.email = inputEmail.value.trim().toLowerCase();

    goToStep(2);
});

// Allow 'Enter' key to submit Step 1
[inputName, inputEmail].forEach(input => {
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            next1.click();
        }
    });
});

// Allow 'Enter' key to submit Step 2
inputCompany.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        next2.click();
    }
});

// Step 2 -> 3 (The Provisioning)
next2.addEventListener('click', async () => {
    if (!inputCompany.value.trim()) return showError('err-2', 'Please enter your company or brand name.', inputCompany);
    if (!siteDomain(inputWebsite.value.trim())) return showError('err-2', 'Please enter your website address, e.g. yourbusiness.com.', inputWebsite);
    showError('err-2', '');
    registrationData.company = inputCompany.value.trim();
    registrationData.tone = tonePicker.querySelector('.tone-option.selected')?.dataset.value || 'Professional & Authoritative';
    // Unguessable ID (random suffix), readable prefix from the company or the person's name
    registrationData.clientId = makeClientId(registrationData.company, registrationData.name);
    const prompt = starterPrompt(registrationData.company, registrationData.tone);

    next2.textContent = 'Creating your chatbot…';
    next2.disabled = true;

    try {
        // PROVISIONING — registers client, saves chatbot config, starts 7-day trial
        const res = await fetch(`${API_BASE}/api/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                clientId: registrationData.clientId,
                signupProof,
                settings: {
                    companyName: registrationData.company,
                    systemPrompt: prompt,
                    website: siteDomain(inputWebsite.value.trim()),
                },
                ...signupTag,
            })
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            // The proof lasts 30 minutes: past that, the visitor confirms the email again and nothing is lost but the wait
            if (err.needsSignIn || err.used) {
                signupProof = '';
                document.getElementById('signed-in-details').hidden = true;
                document.getElementById('signin-options').hidden = false;
                next2.textContent = 'Create my chatbot';
                next2.disabled = false;
                goToStep(1);
                if (err.used) showUsedNotice(err.error);
                else { emailLinkInput.value = registrationData.email || ''; showError('err-1', 'Your confirmation has expired. Press "Verify my email" to confirm your email again.'); }
                return;
            }
            if (err.hasSetup) {
                next2.textContent = 'Create my chatbot';
                next2.disabled = false;
                document.getElementById('err-2').innerHTML = 'This email already has a chatbot. <a href="/dashboard/">Sign in to your dashboard</a>';
                document.getElementById('err-2').hidden = false;
                return;
            }
            throw new Error(err.error || 'We could not create your chatbot.');
        }

        const resData = await res.json();
        setupToken = resData.setupToken || '';

        // Pre-fill the system prompt in step 4
        document.getElementById('settings-prompt').value = prompt;

        // Generate the Embed Code
        embedCode.textContent = '<!-- BytesFX Chatbot Widget Start -->\n'
            + `<script src="https://web.bytesfx.com/widget.js"\n  data-client-id="${registrationData.clientId}"></scr` + 'ipt>\n'
            + '<!-- BytesFX Chatbot Widget End -->';

        // Populate install limits card (trial = 1 domain / 1 installation)
        // A new account has the Free plan's website limit during the trial (see /plans.json)
        const trialDaysLeft = resData.trialDaysLeft || 7;
        const [maxSites, maxDomains] = [1, 1];
        fetch('/plans.json').then(r => r.json()).then(d => {
            const n = d.plans.find(p => p.id === 'free')?.domains;
            if (n) { const a = document.getElementById('install-max-sites'), b = document.getElementById('install-max-domains'); if (a) a.textContent = n; if (b) b.textContent = n; }
        }).catch(() => {});
        const sitesEl = document.getElementById('install-max-sites');
        const domsEl = document.getElementById('install-max-domains');
        const badge = document.getElementById('install-plan-badge');
        if (sitesEl) sitesEl.textContent = maxSites;
        if (domsEl) domsEl.textContent = maxDomains;
        if (badge) badge.textContent = `Trial · ${trialDaysLeft}d left`;

        goToStep(3);
    } catch (e) {
        showError('err-2', e.message === 'Failed to fetch' ? 'Could not reach our servers. Check your connection and try again.' : `${e.message} Please try again.`);
        next2.textContent = 'Create my chatbot';
        next2.disabled = false;
    }
});

back2.addEventListener('click', () => goToStep(1));

// Step 3 → 4 (More Settings)
document.getElementById('btn-more-settings').addEventListener('click', () => goToStep(4));

// Step 4 — pill pickers
document.getElementById('auto-approve-picker').addEventListener('click', (e) => {
    const btn = e.target.closest('.tone-option');
    if (!btn) return;
    document.getElementById('auto-approve-picker').querySelectorAll('.tone-option').forEach(b => { b.classList.remove('selected'); b.setAttribute('aria-pressed', 'false'); });
    btn.classList.add('selected');
    btn.setAttribute('aria-pressed', 'true');
});
document.getElementById('branding-picker').addEventListener('click', (e) => {
    const btn = e.target.closest('.tone-option');
    if (!btn || btn.dataset.locked) return; // badge mandatory during trial
    document.getElementById('branding-picker').querySelectorAll('.tone-option').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
});

document.getElementById('btn-back-4').addEventListener('click', () => goToStep(3));

// The dashboard, opened signed in when the server handed back a grant for this sign-up
const dashboardUrl = (grant) => grant ? `/dashboard/?session_grant=${encodeURIComponent(grant)}` : '/dashboard/';

// "Skip to my dashboard": ask for the grant, then go. Whatever goes wrong, the visitor still
// reaches the dashboard, where they can sign in.
document.getElementById('btn-skip-dash').addEventListener('click', async (e) => {
    e.preventDefault();
    const link = e.currentTarget;
    if (link.dataset.busy) return;
    link.dataset.busy = '1';
    let grant = '';
    try {
        const res = await fetch(`${API_BASE}/api/register-session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ setupToken }) });
        if (res.ok) grant = (await res.json()).sessionGrant || '';
    } catch (_) { /* go to the sign-in screen */ }
    window.location.href = dashboardUrl(grant);
});

document.getElementById('btn-save-settings').addEventListener('click', async () => {
    const btn = document.getElementById('btn-save-settings');
    const status = document.getElementById('settings-status');
    btn.textContent = 'Saving…';
    btn.disabled = true;

    const systemPrompt = document.getElementById('settings-prompt').value.trim();
    const autoApprove = document.getElementById('auto-approve-picker').querySelector('.tone-option.selected')?.dataset.value === '1';
    const showBranding = true; // badge mandatory during 7-day trial; enforced by backend

    try {
        const res = await fetch(`${API_BASE}/api/register-settings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ setupToken, settings: { systemPrompt, autoApproveCampaigns: autoApprove, showBranding } })
        });

        if (res.ok) {
            const done = await res.json().catch(() => ({}));
            status.style.color = '#34d399';
            // With a grant the dashboard opens signed in; without one it asks for a sign-in
            status.textContent = done.sessionGrant
                ? '✓ Saved. Taking you to your dashboard.'
                : `✓ Saved. Taking you to your dashboard. Sign in there as ${registrationData.email}.`;
            status.style.opacity = '1';
            // The grant lasts two minutes, so the wait is short
            setTimeout(() => { window.location.href = dashboardUrl(done.sessionGrant); }, done.sessionGrant ? 1200 : 2500);
        } else {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || 'Save failed');
        }
    } catch (e) {
        status.textContent = e.message === 'Setup session expired.'
            ? 'This setup link expired. Your chatbot is created. Sign in to your dashboard to change these settings.'
            : (e.message === 'Failed to fetch' ? 'Could not reach our servers. Check your connection and try again.' : e.message);
        status.style.color = '#f87171';
        status.style.opacity = '1';
        btn.textContent = 'Save & Finish';
        btn.disabled = false;
    }
});

// Copy — falls back to selecting the code when the Clipboard API is unavailable (http, old browsers)
copyBtn.addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(embedCode.textContent);
        copyBtn.textContent = 'Copied ✓';
    } catch {
        const range = document.createRange();
        range.selectNodeContents(embedCode);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        copyBtn.textContent = 'Press Ctrl/⌘ + C to copy';
    }
    setTimeout(() => { copyBtn.textContent = 'Copy Embed Code'; }, 2500);
});

// Email to developer — opens the visitor's own email app with the code and install steps
document.getElementById('btn-email-dev').addEventListener('click', () => {
    const subject = `Please add our ${registrationData.company || 'BytesFX'} chatbot to the website`;
    const body = `Hi,\n\nPlease add our BytesFX chatbot to every page of the website. Paste this code just before the closing </body> tag:\n\n`
        + `${embedCode.textContent}\n\n`
        + `WordPress: footer.php before </body>, or a "header and footer scripts" plugin.\n`
        + `Shopify: Online Store > Themes > Edit code > theme.liquid, before </body>.\n`
        + `Wix: Settings > Custom code > Body - end, all pages.\n`
        + `Squarespace: Settings > Advanced > Code injection > Footer.\n`
        + `Webflow: Site settings > Custom code > Footer code, then publish.\n\n`
        + `The chat bubble should appear in the bottom corner once it's live. Thanks!`;
    window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
});

// Everything above is set up, and this file sits at the end of the page, so the page is ready
handleSignInReturn();
