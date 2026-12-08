// The chatbot settings in the Manage Clients drawer: loading the client that was opened, and the save
// button. A module, so the tests import it. main.js is a plain script: it calls makeClientEditor (handed
// over by modules.js) with the pieces of the page this code uses, and the tests call it with stand-ins.
export function makeClientEditor(page) {
    // MCB is the page's record of the open client: main.js holds it and other code there reads it, and this
    // code fills it in. The live model list and the "testing the model" line are not among these: main.js
    // replaces the first and declares the second later, so both are read through `page` when they are used
    const {
        document, API_BASE, MCB, apiFetch, cbMode, choicesSaved, domainListOf, ensureModelCatalog, loadClients, mcPlanName,
        mcbEl, mcbHealth, mcbRefreshUI, mcbSetDirty, mcbStatus, modelTestDue, populateModelSelect, salesCollect, salesFill,
        servicesFill, servicesOf,
        configAutoApprove, configBranding, configCampaignMode, configClientId, configCompanyName, configMode, configPrompt,
        configReferral, configWidgetAvatar, configWidgetColor, configWidgetColorPicker, configWidgetName, saveConfigBtn,
        whiteLabelSection,
    } = page;

    async function mcbLoad(cid) {
        MCB.cid = cid; MCB.loaded = false;
        mcbSetDirty(false);
        mcbStatus('Loading…');
        mcbRefreshUI();
        mcbHealth(cid);
        try {
            const [res, crmRes] = await Promise.all([
                apiFetch(`${API_BASE}/api/config?clientId=${encodeURIComponent(cid)}`),
                apiFetch(`${API_BASE}/api/crm-settings?clientId=${encodeURIComponent(cid)}`),
                ensureModelCatalog().catch(e => console.error('Model catalog load failed:', e)),
            ]);
            if (MCB.cid !== cid) return; // another client was opened meanwhile
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
            const data = await res.json();
            // Both must load: the save writes campaign mode and auto-approve too, so defaults shown
            // after a failed load would replace the stored ones
            if (!crmRes.ok) throw new Error((await crmRes.json().catch(() => ({}))).error || `HTTP ${crmRes.status}`);
            const crm = await crmRes.json();
            MCB.plan = data.plan || crm.plan || 'free';
            MCB.inTrial = !!(data.inTrial ?? crm.inTrial);

            configCompanyName.value = data.companyName || '';
            // Only the modes this client's plan includes (the API refuses anything else)
            const allowed = data.modesAllowed || ['scripted'];
            [...configMode.options].forEach(o => {
                const base = o.dataset.label || (o.dataset.label = o.textContent);
                o.disabled = !allowed.includes(o.value);
                o.textContent = o.disabled ? `${base} · not in this plan` : base;
            });
            configMode.value = cbMode(data.mode);
            servicesFill('config-services', data.services);
            const modelSel = mcbEl('config-llm-model');
            if (page.modelCatalog) populateModelSelect(modelSel, data.llmModel || '');
            else { modelSel.innerHTML = '<option value="">Default model (could not load the model list)</option>'; delete modelSel.dataset.filled; }
            mcbEl('config-llm-effort').value = ['low', 'medium', 'high'].includes(data.llmEffort) ? data.llmEffort : 'medium';
            mcbEl('config-llm-effort').dataset.saved = mcbEl('config-llm-effort').value;
            // "Show the AI model to this client": per client, off unless an admin has switched it on
            mcbEl('config-show-model').checked = data.showModel === true;
            configPrompt.value = data.systemPrompt || '';
            mcbEl('config-domains').value = (data.allowedDomains || []).join('\n');
            configReferral.value = data.referralId || '';

            // Badge: required on Free, Trial and Starter (the API enforces it too)
            const brandingLocked = data.brandingMandatory ?? (MCB.inTrial || MCB.plan === 'free' || MCB.plan === 'starter');
            configBranding.checked = brandingLocked ? true : data.showBranding !== false;
            configBranding.disabled = !!brandingLocked;
            mcbEl('config-branding-note').textContent = brandingLocked
                ? (MCB.inTrial && MCB.plan === 'free' ? 'Required during the trial' : `Required on the ${mcPlanName(MCB.plan).replace(/<[^>]*>/g, '')} plan; Pro and above can hide it`)
                : 'Optional on this plan';

            // White label: Business and Enterprise
            whiteLabelSection.style.display = data.whiteLabelEnabled ? 'block' : 'none';
            mcbEl('config-wl-locked').textContent = data.whiteLabelEnabled ? '' : 'Custom bot name, colour and avatar are available on the Business and Enterprise plans.';
            if (data.whiteLabelEnabled) {
                configWidgetName.value = data.widgetName || '';
                const color = data.widgetAccentColor || '#6366f1';
                configWidgetColor.value = color;
                configWidgetColorPicker.value = /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#6366f1';
                configWidgetAvatar.value = data.widgetAvatar || '';
            }

            configCampaignMode.value = ['ai', 'rule', 'manual'].includes(crm.default_campaign_mode) ? crm.default_campaign_mode : 'ai';
            configAutoApprove.checked = crm.auto_approve_campaigns === 1;
            await salesFill('mc-sales', data);
            if (MCB.cid !== cid) return;

            MCB.loaded = true;
            mcbRefreshUI();
            mcbSetDirty(false);
            mcbStatus('');
        } catch (e) {
            mcbStatus(`Could not load this client's settings: ${e.message}`, 'bad');
        }
    }

    function wireConfigSave() {
        saveConfigBtn.addEventListener('click', async () => {
            const cid = MCB.cid || configClientId.value.trim();
            if (!cid) { mcbStatus('Open a client first.', 'bad'); return; }
            // The form saves every field it shows. Until this client's settings have loaded, the fields
            // are empty or still hold the client that was open before, and a save would store those.
            if (!MCB.loaded) { mcbStatus('This client\'s settings have not loaded, so nothing was saved. Open the client again.', 'bad'); return; }
            const avatar = configWidgetAvatar.value.trim();
            if (whiteLabelSection.style.display !== 'none') {
                if (configWidgetColor.value.trim() && !/^#[0-9a-fA-F]{6}$/.test(configWidgetColor.value.trim())) { mcbStatus('Accent colour must be a hex value like #6366f1.', 'bad'); configWidgetColor.focus(); return; }
                if (avatar && !/^https:\/\//i.test(avatar)) { mcbStatus('The avatar must be an https:// image address.', 'bad'); configWidgetAvatar.focus(); return; }
            }
            const settings = {
                companyName: configCompanyName.value.trim(),
                mode: configMode.value,
                services: servicesOf('config-services'),
                llmEffort: mcbEl('config-llm-effort').value,
                showModel: mcbEl('config-show-model').checked,
                systemPrompt: configPrompt.value.trim(),
                allowedDomains: domainListOf(mcbEl('config-domains').value),
                referralId: configReferral.value.trim(),
            };
            if (!configBranding.disabled) settings.showBranding = configBranding.checked;
            const sales = salesCollect('mc-sales');
            if (sales.error) { mcbStatus(sales.error, 'bad'); sales.field.focus(); return; }
            Object.assign(settings, sales.values);
            // Only send the model once the list loaded, so a failed load can't wipe the saved choice
            if (mcbEl('config-llm-model').dataset.filled) settings.llmModel = mcbEl('config-llm-model').value || '';
            if (whiteLabelSection.style.display !== 'none') {
                settings.widgetName = configWidgetName.value.trim();
                settings.widgetAccentColor = configWidgetColor.value.trim();
                settings.widgetAvatar = avatar;
            }

            const mcbChoices = [mcbEl('config-llm-model'), mcbEl('config-llm-effort'), document.getElementById('mc-sales-draft-model'), document.getElementById('mc-sales-read-model')];
            saveConfigBtn.disabled = true;
            mcbStatus(modelTestDue(...mcbChoices) ? page.MODEL_TEST_STATUS : 'Saving…');
            try {
                const res = await apiFetch(`${API_BASE}/api/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: cid, settings }) });
                if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
                const crmRes = await apiFetch(`${API_BASE}/api/crm-settings`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ clientId: cid, default_campaign_mode: configCampaignMode.value, auto_approve_campaigns: configAutoApprove.checked }),
                });
                if (!crmRes.ok) throw new Error(`chatbot saved, but campaign settings failed: ${(await crmRes.json().catch(() => ({}))).error || `HTTP ${crmRes.status}`}`);
                choicesSaved(...mcbChoices);
                mcbEl('config-domains').value = settings.allowedDomains.join('\n');
                mcbSetDirty(false);
                mcbStatus('✓ Chatbot settings saved.', 'ok');
                mcbHealth(cid);
                if (typeof loadClients === 'function') loadClients(true); // refresh the Bot column
            } catch (e) {
                mcbStatus(`Save failed: ${e.message}`, 'bad');
            } finally {
                saveConfigBtn.disabled = false;
            }
        });
    }

    return { mcbLoad, wireConfigSave };
}
