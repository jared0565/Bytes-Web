// The client's own Chatbot page: loading its forms, and the two save buttons (chatbot settings, and
// campaign automation with the follow-up settings) and the email sender's. A module, so the tests import it. main.js is a plain
// script: it calls makeClientForms (handed over by modules.js) with the pieces of the page this code uses,
// and the tests call it with stand-ins.
export function makeClientForms(page) {
    // The signed-in client (`installationData`) is not among these: main.js holds it and other code there
    // reads it, so it is read and replaced through `page`
    const {
        document, API_BASE, apiFetch, cbAdminNote, chatbotSaved, loadChatbotStatus, loadMailBanner, loadModelCatalog, populateCampaignSettings, populateChatbotSettings,
        populateMailSettings, renderChatbotView, salesCollect, salesFill, servicesOf,
    } = page;

    // Which of the Chatbot page's forms hold their saved values. A form posts every field it shows, so
    // one that never loaded must not be saved: it would replace the stored values with empty ones.
    const cbFormLoaded = { websites: false, config: false, campaign: false, mail: false };
    const FORM_NOT_LOADED = 'Not saved: these settings have not loaded. Press Try again at the top of the page.';
    const FORM_NAMES = { websites: 'your websites and plan', config: 'your chatbot settings', campaign: 'your campaign settings', mail: 'your email sender' };

    // Coming back to this page loads it again. A card with unsaved changes keeps them: only one whose saved
    // values have been shown once, so a half-typed field can never stand in for settings that did not load.
    const keepsEdits = (form, card) => cbFormLoaded[form] && !!document.getElementById(card)?.classList.contains('cb-dirty');

    function showLoadError() {
        const missing = Object.keys(FORM_NAMES).filter(k => !cbFormLoaded[k]).map(k => FORM_NAMES[k]);
        const el = document.getElementById('cb-load-error');
        if (!el) return;
        el.hidden = !missing.length;
        if (missing.length) document.getElementById('cb-load-error-text').textContent = `Couldn't load ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')}. Nothing there can be saved until it loads.`;
    }

    async function loadChatbotView() {
        // Load installations first so we have clientId
        try {
            const res = await apiFetch(`${API_BASE}/api/installations`);
            if (res.ok) { page.installationData = await res.json(); cbFormLoaded.websites = true; }
        } catch { /* use cached */ }
        renderChatbotView();
        const status = loadChatbotStatus();
        cbAdminNote();

        const cid = page.installationData.clientId;
        if (!cid) { showLoadError(); return status; }

        // Fetch chatbot config, CRM settings, and mail settings in parallel
        const [configResult, crmResult, mailResult] = await Promise.allSettled([
            apiFetch(`${API_BASE}/api/config?clientId=${encodeURIComponent(cid)}`),
            apiFetch(`${API_BASE}/api/crm-settings`),
            apiFetch(`${API_BASE}/api/mail-settings`),
        ]);

        // The campaigns card is filled by two of these requests and has one "Unsaved changes" mark, so whether
        // each half keeps its changes is settled before either is filled
        const campaigns = document.getElementById('cb-campaigns');
        const keepSales = keepsEdits('config', 'cb-campaigns'), keepCampaign = keepsEdits('campaign', 'cb-campaigns');
        const markCampaigns = () => campaigns?.classList[keepSales || keepCampaign ? 'add' : 'remove']('cb-dirty');

        if (configResult.status === 'fulfilled' && configResult.value.ok) {
            const cfg = await configResult.value.json();
            if (!keepsEdits('config', 'chatbot-settings-card')) populateChatbotSettings(cfg);
            // The model list holds every model's name and price, so it is loaded only for a client an
            // admin has switched "Show the AI model" on for (the server says so in modelShown)
            if (cfg.modelShown === true) loadModelCatalog();
            if (!keepSales) salesFill('cb-sales', cfg).then(markCampaigns);
            cbFormLoaded.config = true;
        }
        if (crmResult.status === 'fulfilled' && crmResult.value.ok) {
            const crm = await crmResult.value.json();
            if (!keepCampaign) { populateCampaignSettings(crm); markCampaigns(); }
            cbFormLoaded.campaign = true;
        }
        if (mailResult.status === 'fulfilled' && mailResult.value.ok) {
            const mail = await mailResult.value.json();
            if (!keepsEdits('mail', 'cb-email')) populateMailSettings(mail);
            cbFormLoaded.mail = true;
        }
        showLoadError();
        await status;
    }

    function wireChatbotSave() {
        document.getElementById('settings-save-chatbot-btn').addEventListener('click', async () => {
            const statusEl = document.getElementById('settings-chatbot-status');
            const cid = page.installationData.clientId;
            if (!cid) { statusEl.textContent = 'Not connected.'; statusEl.style.color = 'var(--error)'; return; }
            if (!cbFormLoaded.config) { statusEl.textContent = FORM_NOT_LOADED; statusEl.style.color = 'var(--error)'; return; }

            const settings = {
                companyName:  document.getElementById('settings-company-name')?.value.trim() || '',
                systemPrompt: document.getElementById('settings-prompt')?.value.trim() || '',
                showBranding: document.getElementById('settings-branding')?.checked !== false,
            };
            // Bot mode is never sent from here: it follows the plan (admins set it in Manage Clients)
            settings.services = servicesOf('settings-services');
            // Only send the model once the list loaded, so a failed load can't wipe the saved choice
            // The AI model is never sent from here: admins assign it in Manage Clients
            // Model and effort are never sent from here: admins assign them in Manage Clients

            // Custom branding, on the plans that show it. Every field is sent, an emptied one as '': the save
            // is merged into what is stored, so a field left out would keep its old value on the widget.
            const wlSection = document.getElementById('settings-wl-section');
            if (wlSection && wlSection.style.display !== 'none') {
                settings.widgetName        = document.getElementById('settings-wl-name')?.value.trim() || '';
                settings.widgetAccentColor = document.getElementById('settings-wl-color')?.value.trim() || '';
                settings.widgetAvatar      = document.getElementById('settings-wl-avatar')?.value.trim() || '';
            }

            statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--text-secondary)';
            try {
                const res = await apiFetch(`${API_BASE}/api/config`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ clientId: cid, settings }),
                });
                if (res.ok) {
                    statusEl.textContent = '✓ Saved!'; statusEl.style.color = 'var(--success)';
                    setTimeout(() => { if (statusEl.textContent.startsWith('✓')) statusEl.textContent = ''; }, 3000);
                    chatbotSaved(); // the company name shown in the sidebar may have changed
                } else {
                    const err = await res.json().catch(() => ({}));
                    statusEl.textContent = err.error || 'Save failed.'; statusEl.style.color = 'var(--error)';
                }
            } catch { statusEl.textContent = 'Network error.'; statusEl.style.color = 'var(--error)'; }
        });
    }

    function wireCampaignSave() {
        document.getElementById('settings-save-campaign-btn').addEventListener('click', async () => {
            const statusEl = document.getElementById('settings-campaign-status');
            const cid = page.installationData.clientId;
            if (!cid) { statusEl.textContent = 'Not connected.'; statusEl.style.color = 'var(--error)'; return; }
            // This button saves the campaign mode and the follow-up settings, which load separately
            if (!cbFormLoaded.config || !cbFormLoaded.campaign) { statusEl.textContent = FORM_NOT_LOADED; statusEl.style.color = 'var(--error)'; return; }

            const mode = document.getElementById('settings-campaign-mode')?.value || 'ai';
            const autoApprove = document.getElementById('settings-auto-approve')?.checked || false;
            const sales = salesCollect('cb-sales');
            if (sales.error) { statusEl.textContent = sales.error; statusEl.style.color = 'var(--error)'; sales.field.focus(); return; }

            statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--text-secondary)';
            try {
                const [res, salesRes] = await Promise.all([
                    apiFetch(`${API_BASE}/api/crm-settings`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ clientId: cid, default_campaign_mode: mode, auto_approve_campaigns: autoApprove }),
                    }),
                    apiFetch(`${API_BASE}/api/config`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ clientId: cid, settings: sales.values }),
                    }),
                ]);
                if (res.ok && !salesRes.ok) {
                    const err = await salesRes.json().catch(() => ({}));
                    statusEl.textContent = `Campaign mode saved, but the follow-up settings weren't: ${err.error || 'save failed'}`; statusEl.style.color = 'var(--error)';
                } else if (res.ok) {
                    statusEl.textContent = '✓ Saved!'; statusEl.style.color = 'var(--success)';
                    setTimeout(() => { if (statusEl.textContent.startsWith('✓')) statusEl.textContent = ''; }, 3000);
                } else {
                    const err = await res.json().catch(() => ({}));
                    statusEl.textContent = err.error || 'Save failed.'; statusEl.style.color = 'var(--error)';
                }
            } catch { statusEl.textContent = 'Network error.'; statusEl.style.color = 'var(--error)'; }
        });
    }

    function wireMailSave() {
        document.getElementById('settings-save-mail-btn').addEventListener('click', async () => {
            const statusEl = document.getElementById('settings-mail-status');
            if (!cbFormLoaded.mail) { statusEl.textContent = FORM_NOT_LOADED; statusEl.style.color = 'var(--error)'; return; }
            const provider  = document.getElementById('settings-mail-provider')?.value || '';
            const fromName  = document.getElementById('settings-mail-from-name')?.value.trim() || '';
            const fromEmail = document.getElementById('settings-mail-from-email')?.value.trim() || '';

            const body = { provider, fromName, fromEmail };

            if (provider === 'smtp') {
                body.smtpHost     = document.getElementById('settings-mail-smtp-host')?.value.trim() || '';
                body.smtpPort     = document.getElementById('settings-mail-smtp-port')?.value.trim() || '587';
                body.smtpSecurity = document.getElementById('settings-mail-smtp-security')?.value || 'tls';
                body.smtpUser     = document.getElementById('settings-mail-smtp-user')?.value.trim() || '';
                const smtpPass    = document.getElementById('settings-mail-smtp-pass')?.value;
                if (smtpPass && smtpPass !== '••••••••') body.smtpPass = smtpPass;
            } else if (provider) {
                const apiKey = document.getElementById('settings-mail-api-key')?.value;
                if (apiKey && !apiKey.startsWith('••••')) body.apiKey = apiKey;
                if (provider === 'mailgun') {
                    body.mailgunDomain = document.getElementById('settings-mail-mailgun-domain')?.value.trim() || '';
                }
            }

            statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--text-secondary)';
            try {
                const res = await apiFetch(`${API_BASE}/api/mail-settings`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
                if (res.ok) {
                    statusEl.textContent = '✓ Saved!'; statusEl.style.color = 'var(--success)';
                    setTimeout(() => { if (statusEl.textContent.startsWith('✓')) statusEl.textContent = ''; }, 3000);
                    // The banner and the status tile follow the new settings straight away
                    loadMailBanner();
                    loadChatbotStatus();
                } else {
                    const err = await res.json().catch(() => ({}));
                    statusEl.textContent = err.error || 'Save failed.'; statusEl.style.color = 'var(--error)';
                }
            } catch { statusEl.textContent = 'Network error.'; statusEl.style.color = 'var(--error)'; }
        });
    }

    return { loadChatbotView, wireChatbotSave, wireCampaignSave, wireMailSave, isLoaded: (form) => cbFormLoaded[form] };
}
