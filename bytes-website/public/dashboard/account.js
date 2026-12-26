// Account settings: the avatar menu's page. Only the signed-in person's own information, apart from the
// business settings (company, branding, chatbot: those are on the Chatbot page and behind the sidebar cog).
// Three cards: Profile (name, photo, email), Security (ways to sign in, 2FA, this device, sessions) and
// Preferences (theme). See docs/superpowers/specs/2026-12-09-account-settings-design.md.
//
// Two rules: the page says "Saved" only after the server said OK, and shows "This device: remembered" only
// after the server said this browser's trust is current for this user. Recovery codes are shown once and
// never kept by the page.
// A module, so the tests import it. main.js calls makeAccountPage (handed over by modules.js).

export const AFTER_SIGNIN_KEY = 'bytes_after_signin';
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_INPUT_MAX = 15 * 1024 * 1024;
const OFFLINE = 'Could not save. Check your connection and try again.';

// A photo is made small in the browser before it is sent: at most 512 px on its long side, re-encoded.
// That drops what a phone stores in the file (where it was taken), and a large phone photo then fits the
// server's 2 MB. A browser that cannot encode WebP (Safari) gets JPEG.
export async function downscaleImage(file, { max = 512, type = 'image/webp', quality = 0.86 } = {}, deps = globalThis) {
    const bmp = await deps.createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = deps.OffscreenCanvas ? new deps.OffscreenCanvas(w, h) : Object.assign(deps.document.createElement('canvas'), { width: w, height: h });
    canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const encode = (t) => canvas.convertToBlob ? canvas.convertToBlob({ type: t, quality }) : new Promise(r => canvas.toBlob(r, t, quality));
    let blob = await encode(type);
    if (!blob || blob.type !== type) blob = await encode('image/jpeg');
    return blob;
}

// The avatar menu, as a disclosure: the button says whether the menu is open; a click outside or Escape
// closes it, and Escape gives focus back to the button. Items are reached with Tab.
export function wireAvatarMenu({ document }) {
    const btn = document.getElementById('user-avatar-btn');
    const menu = document.getElementById('user-dropdown-menu');
    const set = (open) => { menu.classList.toggle('open', open); btn.setAttribute('aria-expanded', String(open)); };
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', (e) => { e.stopPropagation(); set(!menu.classList.contains('open')); });
    document.addEventListener('click', () => set(false));
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !menu.classList.contains('open')) return;
        set(false);
        btn.focus();
    });
    return { close: () => set(false) };
}

// The 2FA code box takes a 6-digit code, or a recovery code (xxxx-xxxx) once that is chosen. While it takes
// digits only (inputmode="numeric"), wireCodeBoxes keeps it to six digits
export function setRecoveryInput(input, on) {
    input.setAttribute('inputmode', on ? 'text' : 'numeric');
    input.setAttribute('autocomplete', on ? 'off' : 'one-time-code');
    input.setAttribute('placeholder', on ? 'XXXX-XXXX' : '000000');
    input.value = '';
}

// Every code box on the page. Authenticator apps show a code as "123 456", and a copied code can come with
// spaces around it, so each box is 11 wide in index.html. A box for a 6-digit code only (inputmode="numeric")
// keeps the digits, at most six: the space, and a seventh key, never leave the page as a wrong code. A box
// that also takes a recovery code is left as typed: the server reads a 6-digit code with or without its space
export function wireCodeBoxes(doc) {
    for (const input of doc.querySelectorAll('input[autocomplete="one-time-code"]')) {
        input.addEventListener('input', () => {
            if (input.getAttribute('inputmode') !== 'numeric') return;
            const digits = input.value.replace(/\D/g, '').slice(0, 6);
            if (digits !== input.value) input.value = digits;
        });
    }
}

// "Sign in again" keeps where to come back to for 15 minutes, in localStorage: an emailed sign-in link
// opens in a new tab, where sessionStorage would be empty. Used once. The way back from Stripe is kept the same
// way (billing-page.js).
export function keepAfterSignin(localStorage, view, now = Date.now) {
    localStorage.setItem(AFTER_SIGNIN_KEY, JSON.stringify({ view, until: now() + 15 * 60 * 1000 }));
}
export function takeAfterSigninView(localStorage, now = Date.now) {
    const raw = localStorage.getItem(AFTER_SIGNIN_KEY);
    if (!raw) return null;
    localStorage.removeItem(AFTER_SIGNIN_KEY);
    try { const { view, until } = JSON.parse(raw); return until > now() && /^(account|billing-(done|cancelled|back)|chat-\d{1,15})$/.test(view) ? view : null; } catch { return null; }
}

// Recovery codes, shown once: a list, Copy, Download .txt, and Done (which clears them from the page)
export function makeCodesPanel(page, ids) {
    const { document } = page;
    const el = (id) => document.getElementById(id);
    let codes = [];
    const text = () => `BytesFX recovery codes\nEach code works once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
    el(ids.copy).addEventListener('click', async () => {
        try { await page.clipboard.writeText(codes.join('\n')); el(ids.copy).textContent = 'Copied'; } catch { el(ids.copy).textContent = 'Copy failed'; }
    });
    el(ids.download).addEventListener('click', () => page.download('bytesfx-recovery-codes.txt', text()));
    el(ids.done).addEventListener('click', () => { hide(); ids.onDone?.(); });
    function show(list) {
        codes = [...list];
        el(ids.list).replaceChildren(...codes.map(c => { const li = document.createElement('li'); li.textContent = c; return li; }));
        el(ids.copy).textContent = 'Copy';
        el(ids.panel).hidden = false;
    }
    function hide() { codes = []; el(ids.list).replaceChildren(); el(ids.panel).hidden = true; }
    return { show, hide };
}

export function makeAccountPage(page) {
    const { document, localStorage, apiFetch, API_BASE } = page;
    const el = (id) => document.getElementById(id);
    const now = page.now || Date.now;
    const downscale = page.downscale || ((f) => downscaleImage(f));
    let me = null;

    const send = async (method, path, body, headers = { 'Content-Type': 'application/json' }) => {
        const res = await apiFetch(`${API_BASE}${path}`, { method, headers, body: body === undefined ? undefined : (headers['Content-Type'] === 'application/json' ? JSON.stringify(body) : body) });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, data };
    };

    // ── Profile ──
    function showPhoto(picture) {
        const img = el('acc-photo-img'), initials = el('acc-photo-initials');
        img.src = picture || '';
        img.hidden = !picture;
        const words = (me?.name || '').trim().split(/\s+/).filter(Boolean);
        initials.textContent = words.length >= 2 ? (words[0][0] + words[words.length - 1][0]).toUpperCase() : ((words[0] || '?')[0]).toUpperCase();
        initials.hidden = !!picture;
        el('acc-photo-remove').hidden = !picture;
    }
    const syncSave = () => { el('acc-name-save').disabled = el('acc-name').value.trim() === (me?.name || '').trim(); };

    async function saveName() {
        const status = el('acc-name-status'), error = el('acc-name-error'), name = el('acc-name').value;
        status.textContent = ''; error.textContent = '';
        el('acc-name-save').disabled = true;
        try {
            const r = await send('PUT', '/api/account/profile', { name });
            if (r.ok) {
                me = { ...(me || {}), name: r.data.name ?? name.trim() };
                el('acc-name').value = me.name;
                status.textContent = 'Saved';
                page.onProfileSaved({ name: me.name });
                showPhoto(me.picture);
                return;
            }
            error.textContent = r.data.error || OFFLINE;
        } catch { error.textContent = OFFLINE; }
        syncSave();
    }

    async function uploadPhoto(file) {
        const status = el('acc-photo-status');
        status.textContent = '';
        if (!file) return;
        if (!PHOTO_TYPES.includes(file.type)) { status.textContent = 'Use a JPG, PNG or WebP photo.'; return; }
        if (file.size > PHOTO_INPUT_MAX) { status.textContent = 'That photo is too large. Choose one under 15 MB.'; return; }
        status.textContent = 'Uploading…';
        try {
            const blob = await downscale(file);
            const r = await send('PUT', '/api/account/photo', blob, { 'Content-Type': blob.type });
            if (r.ok) {
                me = { ...(me || {}), picture: r.data.picture || '' };
                showPhoto(me.picture);
                status.textContent = 'Photo updated';
                page.onProfileSaved({ picture: me.picture });
                return;
            }
            status.textContent = r.data.error || OFFLINE;
        } catch { status.textContent = 'That photo could not be read. Try another one.'; }
    }

    async function removePhoto() {
        const status = el('acc-photo-status');
        try {
            const r = await send('DELETE', '/api/account/photo');
            if (!r.ok) { status.textContent = r.data.error || OFFLINE; return; }
            me = { ...(me || {}), picture: '' };
            showPhoto('');
            status.textContent = 'Photo removed';
            page.onProfileSaved({ picture: '' });
        } catch { status.textContent = OFFLINE; }
    }

    async function resetFromProvider(what) {
        const status = el(what === 'name' ? 'acc-name-status' : 'acc-photo-status');
        try {
            const r = await send('PUT', '/api/account/profile', what === 'name' ? { resetName: true } : { resetPhoto: true });
            status.textContent = r.ok
                ? (what === 'name' ? 'Your name from Google or LinkedIn returns at your next sign-in with them.' : 'Your photo from Google or LinkedIn returns at your next sign-in with them.')
                : (r.data.error || OFFLINE);
        } catch { status.textContent = OFFLINE; }
    }

    // ── Security ──
    function render2fa() {
        const tf = me.twoFactor || {};
        const admin = me.role === 'admin';
        // The server could not read it (see /api/auth/me): say so rather than guess "Off"
        if (tf.unknown) {
            el('acc-2fa-state').textContent = "Couldn't load your two-factor status. Reload the page.";
            for (const id of ['acc-2fa-on', 'acc-2fa-create', 'acc-2fa-new', 'acc-2fa-replace', 'acc-2fa-off']) el(id).hidden = true;
            return;
        }
        let state;
        if (!tf.enabled) state = admin ? 'Not set up yet' : 'Off';
        else {
            const codes = tf.recoveryLeft > 0 ? `${tf.recoveryLeft} recovery code${tf.recoveryLeft === 1 ? '' : 's'} left` : 'No recovery codes yet';
            state = `On${admin ? ' (required for admins)' : ''} · ${codes}`;
        }
        el('acc-2fa-state').textContent = state;
        el('acc-2fa-create').hidden = !(tf.enabled && !tf.recoveryLeft);
        el('acc-2fa-new').hidden = !(tf.enabled && tf.recoveryLeft > 0);
        el('acc-2fa-replace').hidden = !tf.enabled;
        // A client turns it on and off here; an admin's is required, and set up at sign-in
        el('acc-2fa-on').hidden = admin || !!tf.enabled;
        el('acc-2fa-off').hidden = admin || !tf.enabled;
    }

    const codesPanel = makeCodesPanel(page, { panel: 'acc-codes', list: 'acc-codes-list', copy: 'acc-codes-copy', download: 'acc-codes-download', done: 'acc-codes-done' });
    function showCodes(codes) {
        me = { ...(me || {}), twoFactor: { ...me?.twoFactor, recoveryLeft: codes.length } };
        render2fa();
        codesPanel.show(codes);
    }

    // The one code box serves "new recovery codes" and "turn off": what it does is set when it opens
    let codeFor = 'codes';
    function askCode(purpose = 'codes') {
        codeFor = purpose;
        el('acc-2fa-code-submit').textContent = purpose === 'off' ? 'Turn off' : 'Get new codes';
        el('acc-2fa-status').textContent = '';
        el('acc-2fa-error').textContent = '';
        el('acc-2fa-code').value = '';
        el('acc-2fa-code-form').hidden = false;
        el('acc-2fa-code').focus();
    }
    async function newRecoveryCodes(code) {
        el('acc-2fa-error').textContent = '';
        try {
            const r = await send('POST', '/api/account/2fa/recovery', { code });
            if (!r.ok) { el('acc-2fa-error').textContent = r.data.error || OFFLINE; return; }
            el('acc-2fa-code-form').hidden = true;
            showCodes(r.data.codes || []);
        } catch { el('acc-2fa-error').textContent = OFFLINE; }
    }

    // ── A client turns 2FA on (a recent sign-in, then a code from the new app) and off (a current code) ──
    async function enableStart() {
        el('acc-2fa-error').textContent = ''; el('acc-2fa-status').textContent = '';
        try {
            const r = await send('POST', '/api/account/2fa/enable/start', {});
            if (r.status === 403 && r.data.reauth) { askReauth(r.data.error); return; }
            if (!r.ok) { el('acc-2fa-error').textContent = r.data.error || OFFLINE; return; }
            el('acc-enable-qr').src = (await page.renderQr(r.data.uri)) || '';
            el('acc-enable-secret').textContent = r.data.secret || '';
            el('acc-enable-link').href = r.data.uri || '';
            el('acc-enable-code').value = ''; el('acc-enable-error').textContent = '';
            el('acc-enable').hidden = false;
            el('acc-enable-code').focus();
        } catch { el('acc-2fa-error').textContent = OFFLINE; }
    }
    function closeEnable() {
        el('acc-enable').hidden = true;
        el('acc-enable-secret').textContent = ''; el('acc-enable-qr').src = ''; el('acc-enable-link').href = '#';
    }
    async function enableConfirm(code) {
        // One request at a time: a second press would send the same code again
        const button = el('acc-enable-confirm');
        if (button.disabled) return;
        button.disabled = true;
        el('acc-enable-error').textContent = '';
        try {
            const r = await send('POST', '/api/account/2fa/enable/confirm', { code });
            if (r.status === 403 && r.data.reauth) { closeEnable(); askReauth(r.data.error); return; }
            if (!r.ok) { el('acc-enable-error').textContent = r.data.error || OFFLINE; return; }
            closeEnable();
            me = { ...(me || {}), twoFactor: { ...me?.twoFactor, enabled: true } };
            showCodes(r.data.codes || []);
            // Turning it on ends every remembered device: ask again, and let the avatar menu follow
            await refreshDevice();
            page.onDeviceChanged?.();
        } catch { el('acc-enable-error').textContent = OFFLINE; }
        finally { button.disabled = false; }
    }
    async function disable(code) {
        el('acc-2fa-error').textContent = '';
        try {
            const r = await send('POST', '/api/account/2fa/disable', { code });
            if (!r.ok) { el('acc-2fa-error').textContent = r.data.error || OFFLINE; return; }
            el('acc-2fa-code-form').hidden = true;
            me = { ...(me || {}), twoFactor: { ...me?.twoFactor, enabled: false, recoveryLeft: 0 } };
            render2fa();
            el('acc-2fa-status').textContent = 'Two-factor auth is off.';
            // Nothing is remembered any more: this browser's trust is ended too, so no notice claims otherwise
            localStorage.removeItem('bytes_device_trust');
            await refreshDevice();
            page.onDeviceChanged?.();
        } catch { el('acc-2fa-error').textContent = OFFLINE; }
    }

    function askReauth(message) {
        el('acc-reauth-text').textContent = message || 'For your security, sign in again to do this.';
        el('acc-reauth').hidden = false;
    }
    async function replaceStart() {
        el('acc-replace-error').textContent = '';
        try {
            const r = await send('POST', '/api/account/2fa/replace/start', {});
            if (r.status === 403 && r.data.reauth) { askReauth(r.data.error); return; }
            if (!r.ok) { el('acc-2fa-error').textContent = r.data.error || OFFLINE; return; }
            el('acc-replace-qr').src = (await page.renderQr(r.data.uri)) || '';
            el('acc-replace-secret').textContent = r.data.secret || '';
            el('acc-replace-link').href = r.data.uri || '';
            el('acc-replace-old').value = ''; el('acc-replace-new').value = '';
            el('acc-replace').hidden = false;
        } catch { el('acc-2fa-error').textContent = OFFLINE; }
    }
    async function replaceConfirm(code, newCode) {
        el('acc-replace-error').textContent = '';
        try {
            const r = await send('POST', '/api/account/2fa/replace/confirm', { code, newCode });
            if (r.status === 403 && r.data.reauth) { el('acc-replace').hidden = true; askReauth(r.data.error); return; }
            if (!r.ok) { el('acc-replace-error').textContent = r.data.error || OFFLINE; return; }
            el('acc-replace').hidden = true;
            el('acc-replace-secret').textContent = '';
            showCodes(r.data.codes || []);
            // A new authenticator ends every remembered device, this one included: ask again, and let the
            // avatar menu's "Forget this device" follow
            await refreshDevice();
            page.onDeviceChanged?.();
        } catch { el('acc-replace-error').textContent = OFFLINE; }
    }

    async function refreshDevice() {
        const row = el('acc-device-row');
        const token = localStorage.getItem('bytes_device_trust');
        row.hidden = true;
        if (!token) return false;
        try {
            const r = await send('POST', '/api/account/device-status', { trustToken: token });
            row.hidden = !(r.ok && r.data.trustedForMe === true);
        } catch { row.hidden = true; }
        return !row.hidden;
    }

    // ── Preferences ──
    function renderTheme() {
        const dark = page.getTheme() === 'dark';
        el('acc-theme-dark').setAttribute('aria-pressed', String(dark));
        el('acc-theme-light').setAttribute('aria-pressed', String(!dark));
    }

    // ── Wiring (once) ──
    el('acc-name').addEventListener('input', () => { el('acc-name-status').textContent = ''; syncSave(); });
    el('acc-name-save').addEventListener('click', saveName);
    el('acc-name-reset').addEventListener('click', () => resetFromProvider('name'));
    el('acc-photo-upload').addEventListener('click', () => el('acc-photo-input').click());
    el('acc-photo-input').addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; return uploadPhoto(f); });
    el('acc-photo-remove').addEventListener('click', removePhoto);
    el('acc-photo-reset').addEventListener('click', () => resetFromProvider('photo'));
    el('acc-2fa-create').addEventListener('click', () => askCode('codes'));
    el('acc-2fa-new').addEventListener('click', () => askCode('codes'));
    el('acc-2fa-off').addEventListener('click', () => askCode('off'));
    // One request per press: a second press (or Enter) while one is out would send the same code again
    async function once(buttonId, go) {
        const button = el(buttonId);
        if (button.disabled) return;
        button.disabled = true;
        try { await go(); } finally { button.disabled = false; }
    }
    const submitCode = () => once('acc-2fa-code-submit', () => {
        const code = el('acc-2fa-code').value.trim();
        return codeFor === 'off' ? disable(code) : newRecoveryCodes(code);
    });
    const confirmReplace = () => once('acc-replace-confirm', () => replaceConfirm(el('acc-replace-old').value.trim(), el('acc-replace-new').value.trim()));
    // Enter in a code box does what its button does
    const onEnter = (id, go) => el(id).addEventListener('keydown', (e) => { if (e.key !== 'Enter') return undefined; e.preventDefault(); return go(); });
    el('acc-2fa-code-submit').addEventListener('click', submitCode);
    onEnter('acc-2fa-code', submitCode);
    onEnter('acc-enable-code', () => enableConfirm(el('acc-enable-code').value.trim()));
    onEnter('acc-replace-new', confirmReplace);
    el('acc-2fa-on').addEventListener('click', enableStart);
    el('acc-enable-confirm').addEventListener('click', () => enableConfirm(el('acc-enable-code').value.trim()));
    el('acc-enable-cancel').addEventListener('click', closeEnable);
    el('acc-2fa-code-cancel').addEventListener('click', () => { el('acc-2fa-code-form').hidden = true; });
    el('acc-2fa-replace').addEventListener('click', replaceStart);
    el('acc-replace-confirm').addEventListener('click', confirmReplace);
    el('acc-replace-cancel').addEventListener('click', () => { el('acc-replace').hidden = true; el('acc-replace-secret').textContent = ''; });
    el('acc-reauth-btn').addEventListener('click', () => { keepAfterSignin(localStorage, 'account', now); page.logOut(); });
    el('acc-theme-dark').addEventListener('click', () => { page.setTheme(true); renderTheme(); });
    el('acc-theme-light').addEventListener('click', () => { page.setTheme(false); renderTheme(); });

    function render(data) {
        me = { ...data };
        const has = !!me.hasProfile;
        el('acc-no-profile').hidden = has;
        el('acc-profile-card').hidden = !has;
        el('acc-security-card').hidden = !has;
        el('acc-prefs-card').hidden = false;
        renderTheme();
        if (!has) return;
        el('acc-name').value = me.name || '';
        el('acc-name-status').textContent = ''; el('acc-name-error').textContent = '';
        syncSave();
        el('acc-email').textContent = me.signInEmail || '';
        el('acc-signin-ways').textContent = me.role === 'admin'
            ? 'Google or LinkedIn with this email.'
            : 'Google or LinkedIn with this email, or a sign-in link sent to it.';
        showPhoto(me.picture);
        render2fa();
        for (const id of ['acc-2fa-code-form', 'acc-replace', 'acc-reauth', 'acc-enable']) el(id).hidden = true;
        el('acc-2fa-status').textContent = '';
        codesPanel.hide();
    }

    // Opening the page reads the account afresh (another tab may have changed it)
    async function open() {
        try {
            const res = await apiFetch(`${API_BASE}/api/auth/me`);
            if (res.ok) render(await res.json());
        } catch { /* the page keeps what it showed */ }
        await refreshDevice();
    }

    return { open, render, saveName, uploadPhoto, removePhoto, newRecoveryCodes, replaceStart, replaceConfirm, refreshDevice, enableStart, enableConfirm, disable };
}
