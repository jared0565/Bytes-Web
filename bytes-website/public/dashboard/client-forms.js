// The client's own Chatbot page: loading its forms, and the two save buttons (chatbot settings, and
// campaign automation with the follow-up settings). A module, so the tests import it. main.js is a plain
// script: it calls makeClientForms (handed over by modules.js) with the pieces of the page this code uses,
// and the tests call it with stand-ins.
export function makeClientForms(page) {
    // The signed-in client (`installationData`) is not among these: main.js holds it and other code there
    // reads it, so it is read and replaced through `page`
    const {
        document, API_BASE, apiFetch, cbAdminNote, chatbotSaved, loadChatbotStatus, loadModelCatalog, populateCampaignSettings, populateChatbotSettings,
        populateMailSettings, renderChatbotView, salesCollect, salesFill, servicesOf,
    } = page;

    // Which of the Chatbot page's forms hold their saved values. A form posts every field it shows, so
    // one that never loaded must not be saved: it would replace the stored values with empty ones.
    const cbFormLoaded = { config: false, campaign: false };
    const FORM_NOT_LOADED = 'Your settings have not loaded, so nothing was saved. Reload the page and try again.';

    async function loadChatbotView() {
        // Load installations first so we have clientId
        try {
            const res = await apiFetch(`${API_BASE}/api/installations`);
            if (res.ok) page.installationData = await res.json();
        } catch { /* use cached */ }
        renderChatbotView();
        const status = loadChatbotStatus();
        cbAdminNote();

        const cid = page.installationData.clientId;
        if (!cid) return status;

        // Fetch chatbot config, CRM settings, and mail settings in parallel
        const [configResult, crmResult, mailResult] = await Promise.allSettled([
            apiFetch(`${API_BASE}/api/config?clientId=${encodeURIComponent(cid)}`),
            apiFetch(`${API_BASE}/api/crm-settings`),
            apiFetch(`${API_BASE}/api/mail-settings`),
        ]);

        if (configResult.status === 'fulfilled' && configResult.value.ok) {
            const cfg = await configResult.value.json();
            populateChatbotSettings(cfg);
            // The model list holds every model's name and price, so it is loaded only for a client an
            // admin has switched "Show the AI model" on for (the server says so in modelShown)
            if (cfg.modelShown === true) loadModelCatalog();
            salesFill('cb-sales', cfg).then(() => document.getElementById('cb-campaigns')?.classList.remove('cb-dirty'));
            cbFormLoaded.config = true;
        }
        if (crmResult.status === 'fulfilled' && crmResult.value.ok) {
            populateCampaignSettings(await crmResult.value.json());
            cbFormLoaded.campaign = true;
        }
        if (mailResult.status === 'fulfilled' && mailResult.value.ok) {
            populateMailSettings(await mailResult.value.json());
        }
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

    return { loadChatbotView, wireChatbotSave, wireCampaignSave };
}
