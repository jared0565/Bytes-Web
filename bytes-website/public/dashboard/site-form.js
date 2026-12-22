// The Bytes website settings form (admins): loading it, and saving it. A module, so the tests import it.
// main.js is a plain script: it calls makeSiteForm (handed over by modules.js) with the pieces of the page
// this code uses, and the tests call it with stand-ins. Reads and writes /api/site-settings, which only
// ever touches the house client ("default").
export function makeSiteForm(page) {
    // The live model list is not among these: it is read from `page` when the form loads
    const {
        document, API_BASE, MODEL_TEST_STATUS, apiFetch, cbMode, choicesSaved, ensureModelCatalog, loadPlatformModels, loadSiteMail,
        modelCostHtml, modelTestDue, populateModelSelect, salesCollect, salesFill, servicesFill, servicesOf, siteDomainList, siteHealth, siteRefreshUI,
    } = page;

    // True once the website form holds its saved values (see the save handler)
    let siteFormLoaded = false;
    const hasEdits = () => !!document.getElementById('site-card')?.classList.contains('cb-dirty');

    async function loadSiteSettings() {
        loadPlatformModels();
        siteHealth();
        loadSiteMail();
        const status = document.getElementById('site-status');
        const modelSel = document.getElementById('site-llm-model');
        if (!modelSel) return;
        status.textContent = 'Loading…';
        status.style.color = 'var(--text-secondary)';
        try {
            const [res] = await Promise.all([
                apiFetch(`${API_BASE}/api/site-settings`),
                ensureModelCatalog().catch(e => { console.error('Model catalog load failed:', e); }),
            ]);
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
            const d = await res.json();
            // Coming back to this page, or Refresh, loads it again: changes not saved yet stay. Not on the first
            // load, or a half-typed field would stand in for settings that were never shown
            if (siteFormLoaded && hasEdits()) { status.textContent = ''; return; }
            document.getElementById('site-company-name').value = d.companyName || '';
            document.getElementById('site-mode').value = cbMode(d.mode);
            servicesFill('site-services', d.services);
            document.getElementById('site-llm-effort').value = ['low', 'medium', 'high'].includes(d.llmEffort) ? d.llmEffort : 'medium';
            document.getElementById('site-llm-effort').dataset.saved = document.getElementById('site-llm-effort').value;
            document.getElementById('site-domains').value = (d.allowedDomains || []).join('\n');
            document.getElementById('site-prompt').value = d.systemPrompt || '';
            document.querySelectorAll('#site-settings-view [data-social]').forEach(el => {
                el.value = (d.socials || {})[el.dataset.social] || '';
                el.removeAttribute('aria-invalid');
            });
            if (page.modelCatalog) populateModelSelect(modelSel, d.llmModel || '');
            else modelSel.innerHTML = '<option value="">Default model (could not load the model list)</option>';
            document.getElementById('site-llm-cost').innerHTML = modelCostHtml(modelSel.value);
            await salesFill('site-sales', d);
            siteFormLoaded = true;
            status.textContent = '';
            siteRefreshUI();
            document.getElementById('site-card')?.classList.remove('cb-dirty');
        } catch (e) {
            status.textContent = `Could not load website settings: ${e.message}`;
            status.style.color = 'var(--error)';
        }
    }

    function wireSiteSave() {
        document.getElementById('site-save-btn')?.addEventListener('click', async () => {
            const status = document.getElementById('site-status');
            const btn = document.getElementById('site-save-btn');
            const modelSel = document.getElementById('site-llm-model');
            // The form posts every field: saved before it loaded, it would store an empty name, empty
            // instructions and an empty website list for the Bytes site's own chatbot
            if (!siteFormLoaded) { status.textContent = 'The website settings have not loaded, so nothing was saved. Reload the page and try again.'; status.style.color = 'var(--error)'; return; }
            const body = {
                companyName: document.getElementById('site-company-name').value.trim(),
                mode: document.getElementById('site-mode').value,
                services: servicesOf('site-services'),
                llmEffort: document.getElementById('site-llm-effort').value,
                allowedDomains: siteDomainList(),
                systemPrompt: document.getElementById('site-prompt').value.trim(),
                socials: Object.fromEntries([...document.querySelectorAll('#site-settings-view [data-social]')].map(el => [el.dataset.social, el.value.trim()])),
            };
            document.querySelectorAll('#site-settings-view [data-social]').forEach(el => el.removeAttribute('aria-invalid'));
            // Only send the model once the list loaded, so a failed load can't wipe the saved choice
            if (modelSel.dataset.filled) body.llmModel = modelSel.value || '';
            const sales = salesCollect('site-sales');
            if (sales.error) { status.textContent = sales.error; status.style.color = 'var(--error)'; sales.field.focus(); return; }
            Object.assign(body, sales.values);
            const siteChoices = [modelSel, document.getElementById('site-llm-effort'), document.getElementById('site-sales-draft-model'), document.getElementById('site-sales-read-model')];
            btn.disabled = true;
            status.textContent = modelTestDue(...siteChoices) ? MODEL_TEST_STATUS : 'Saving…';
            status.style.color = 'var(--text-secondary)';
            try {
                const res = await apiFetch(`${API_BASE}/api/site-settings`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    (data.fields || []).forEach(f => document.getElementById(`site-social-${f}`)?.setAttribute('aria-invalid', 'true'));
                    throw new Error(data.error || `HTTP ${res.status}`);
                }
                choicesSaved(...siteChoices);
                if (data.socials) document.querySelectorAll('#site-settings-view [data-social]').forEach(el => { el.value = data.socials[el.dataset.social] || ''; });
                const dropped = body.allowedDomains.length - (data.allowedDomains || []).length;
                if (data.allowedDomains) document.getElementById('site-domains').value = data.allowedDomains.join('\n');
                status.textContent = dropped > 0 ? `Saved. ${dropped} invalid domain${dropped === 1 ? ' was' : 's were'} skipped.` : 'Website settings saved.';
                status.style.color = 'var(--success)';
            } catch (e) {
                status.textContent = `Save failed: ${e.message}`;
                status.style.color = 'var(--error)';
            } finally {
                btn.disabled = false;
            }
        });
    }

    return { loadSiteSettings, wireSiteSave };
}
