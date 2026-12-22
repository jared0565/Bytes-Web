// The campaign window: one lead's follow-up emails, written by AI, by hand or from a template. A module,
// so the tests import it; main.js calls makeCampaignWindow with the pieces of the page this code uses.
//
// The window is one set of fields used for every lead, and its answers come back late (an AI draft takes
// up to 30 seconds). So after every wait it checks that the same lead is still open, and it offers no
// Save until that lead's emails have loaded.
export function makeCampaignWindow(page) {
    const { document, API_BASE, apiFetch, applyModalPlanState, confirm, escapeHtml, isFreeLocked, leadById, loadLeads, showUpgradeModal } = page;
    const el = (id) => document.getElementById(id);
    const sequenceModal = el('sequence-modal');
    const sequenceLoading = el('sequence-loading');
    const sequenceEditorContainer = el('sequence-editor-container');
    const saveSequenceBtn = el('save-sequence-btn');
    const approveSequenceBtn = el('approve-sequence-btn');
    const sequenceStatus = el('sequence-status');
    const toggleAiBtn = el('toggle-ai');
    const toggleManualBtn = el('toggle-manual');
    const toggleRuleBtn = el('toggle-rule');
    const addManualStepBtn = el('add-manual-step-btn');
    const templateSelectorContainer = el('template-selector-container');
    const templateSelect = el('template-select');

    let currentLeadId = null;
    let currentSequences = [];
    let loaded = false; // the open lead's saved emails are known (there may be none)
    let campaignMode = 'ai';
    let availableTemplates = [];
    const drafting = new Map(); // AI drafts on their way, by lead: closing and reopening must not order a second

    const saving = new Map(); // drafts being saved, by lead: until a new email has its id, a second save would add it twice
    let visit = 0; // goes up each time the window opens, so an answer knows if it is still wanted

    const isOpen = (v) => visit === v;
    const say = (text, color = '') => { sequenceStatus.innerText = text; sequenceStatus.style.color = color; };
    const blankStep = () => ({ email_number: 1, subject: '', body: '', status: 'draft' });

    function updateModeUI(mode) {
        for (const [btn, name] of [[toggleAiBtn, 'ai'], [toggleManualBtn, 'manual'], [toggleRuleBtn, 'rule']]) {
            btn.style.background = mode === name ? 'var(--accent-color)' : 'transparent';
            btn.style.color = mode === name ? 'white' : 'var(--text-secondary)';
        }
        // Both write into the lead's emails, so they wait until those are known
        addManualStepBtn.classList.toggle('hidden', mode !== 'manual' || !loaded);
        templateSelectorContainer.classList.toggle('hidden', mode !== 'rule' || !loaded);
    }

    async function loadTemplates() {
        if (availableTemplates.length > 0) return;
        try {
            const res = await apiFetch(`${API_BASE}/api/templates`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            availableTemplates = await res.json();
            templateSelect.innerHTML = '<option value="">-- Choose a predefined sequence --</option>' +
                availableTemplates.map(t => `<option value="${Number(t.id)}">${escapeHtml(t.name)}</option>`).join('');
        } catch (e) { console.error('Error loading templates', e); }
    }

    async function fetchSequences(leadId) {
        const res = await apiFetch(`${API_BASE}/api/sequences?leadId=${leadId}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!Array.isArray(data)) throw new Error('Unexpected answer');
        return data;
    }

    function show(sequences) {
        currentSequences = sequences;
        loaded = true;
        updateModeUI(campaignMode);
        renderSequenceEditor();
    }

    // Nothing to edit or save: an empty form here would be saved over, or next to, the lead's own emails
    function showNotLoaded(text) {
        loaded = false;
        currentSequences = [];
        updateModeUI(campaignMode);
        saveSequenceBtn.classList.add('hidden');
        approveSequenceBtn.classList.add('hidden');
        sequenceEditorContainer.innerHTML = '<button type="button" class="btn btn-outline" id="sequence-retry">Try again</button>';
        const leadId = currentLeadId;
        el('sequence-retry').addEventListener('click', () => openSequenceModal(leadId));
        say(text, 'var(--error)');
    }

    async function openSequenceModal(id) {
        const leadId = Number(id); // API requires a numeric leadId
        currentLeadId = leadId;
        const mine = ++visit;
        // Whatever the last lead left here is gone before anything is asked for
        currentSequences = [];
        loaded = false;
        templateSelect.value = '';
        // Free plan (post-trial): default to manual mode — AI is locked
        campaignMode = isFreeLocked() ? 'manual' : 'ai';
        updateModeUI(campaignMode);

        sequenceModal.classList.remove('hidden');
        sequenceEditorContainer.innerHTML = '';
        saveSequenceBtn.classList.add('hidden');
        approveSequenceBtn.classList.add('hidden');
        say('');

        // Apply lock state for the plan
        applyModalPlanState();

        // Get context on the current lead
        const lead = leadById(leadId);
        el('sequence-lead').textContent = lead ? `To ${lead.name || 'unnamed lead'}${lead.email ? ` (${lead.email})` : ''}` : '';
        const unverified = !!lead && lead.is_verified === 0;
        if (unverified) say('⚠️ Lead Email Unverified. You can draft sequences, but you cannot approve/send them yet.', '#F44336');
        approveSequenceBtn.disabled = unverified;
        approveSequenceBtn.style.opacity = unverified ? '0.5' : '1';
        approveSequenceBtn.style.cursor = unverified ? 'not-allowed' : 'pointer';

        // Fetch existing sequences
        sequenceLoading.classList.remove('hidden');
        try {
            await saving.get(leadId);
            const data = await fetchSequences(leadId);
            if (!isOpen(mine)) return;
            if (data.length) show(data);
            else if (campaignMode === 'ai') await generateSequence(leadId, mine);
            else writeByHand();
        } catch (e) {
            if (isOpen(mine)) showNotLoaded('This lead\'s emails could not be loaded.');
        } finally {
            if (isOpen(mine)) sequenceLoading.classList.add('hidden');
        }
    }

    // The lead has no emails yet, and none are on their way
    function writeByHand() {
        loaded = true;
        updateModeUI(campaignMode);
        if (campaignMode === 'manual') show([blankStep()]);
    }

    async function generateSequence(leadId, mine) {
        say('');
        const failed = (text, color = 'var(--error)') => { if (isOpen(mine)) { writeByHand(); say(text, color); } };

        // Block AI generation for post-trial free accounts
        if (isFreeLocked()) return failed('🔒 AI generation is not available on the Free plan. Upgrade to unlock this feature.', 'var(--warning, #f59e0b)');

        let res;
        try {
            if (!drafting.has(leadId)) {
                drafting.set(leadId, apiFetch(`${API_BASE}/api/generate-sequence`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ leadId }),
                }).then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) })).finally(() => drafting.delete(leadId)));
            }
            res = await drafting.get(leadId);
        } catch (e) {
            return failed('Network error generating sequence.');
        }
        if (!isOpen(mine)) return;
        if (!res.ok) {
            return failed(res.data.planLimited
                ? '🔒 AI generation is not available on the Free plan. Upgrade to unlock this feature.'
                : 'Failed to generate sequence via AI.');
        }
        const written = await fetchSequences(leadId); // a failure here is shown by openSequenceModal, with Try again
        if (isOpen(mine)) show(written);
    }

    function renderSequenceEditor() {
        if (!loaded || !currentSequences.length) return;

        // Check global status of this lead's sequence
        const isApproved = approved();

        sequenceEditorContainer.innerHTML = currentSequences.map((seq, index) => `
        <div class="sequence-step" style="margin-bottom: 2rem; padding: 1.5rem; border: 1px solid var(--border-color); border-radius: 8px; background: rgba(0,0,0,0.2);">
            <h4 style="margin-top: 0; margin-bottom: 1rem; color: var(--accent-color); font-size: 1.1rem;">Email ${Number(seq.email_number)} <span style="font-size: 0.8rem; font-weight: 400; color: var(--text-secondary);">(Sends approx ${Number(seq.email_number)} day${seq.email_number > 1 ? 's' : ''} after approval)</span></h4>
            <div class="form-group" style="margin-bottom: 1rem;">
                <label style="font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 0.25rem; display: block;">Subject Line</label>
                <input type="text" id="seq-subject-${index}" value="${escapeHtml(seq.subject)}" ${isApproved ? 'disabled' : ''} style="width: 100%; padding: 0.5rem; background: var(--bg-secondary); border: 1px solid var(--border-color); color: white; border-radius: 4px;">
            </div>
            <div class="form-group">
                <label style="font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 0.25rem; display: block;">Body</label>
                <textarea id="seq-body-${index}" style="width: 100%; min-height: 200px; padding: 0.5rem; background: var(--bg-secondary); border: 1px solid var(--border-color); color: white; border-radius: 4px; resize: vertical;" ${isApproved ? 'disabled' : ''}>${escapeHtml(seq.body)}</textarea>
            </div>
        </div>
    `).join('');

        saveSequenceBtn.classList.toggle('hidden', isApproved);
        approveSequenceBtn.classList.toggle('hidden', isApproved);
        if (isApproved) say('Campaign is already Approved/Active and cannot be edited.', 'var(--text-secondary)');
    }

    // What is typed in the fields goes into the emails before they are drawn again
    function keepTyped() {
        currentSequences.forEach((seq, i) => {
            const subjEl = el(`seq-subject-${i}`), bodyEl = el(`seq-body-${i}`);
            if (subjEl) seq.subject = subjEl.value;
            if (bodyEl) seq.body = bodyEl.value;
        });
    }

    function stillSaving() {
        if (!saving.has(currentLeadId)) return false;
        say('Still saving. Try again in a moment.', 'var(--text-secondary)');
        return true;
    }

    const approved = () => currentSequences.some(s => s.status !== 'draft');

    // Returns true when every draft saved, so Approve can wait for it
    async function saveDrafts() {
        if (!loaded) return false;
        // Read everything before the first wait: the fields may show another lead by the time it ends
        const leadId = currentLeadId, mine = visit;
        if (!currentSequences.length) { say('There are no emails to save yet.', 'var(--text-secondary)'); return false; }
        if (approved()) return false;
        if (stillSaving()) return false;
        const rows = currentSequences.map((seq, i) => ({ seq, subject: el(`seq-subject-${i}`).value, body: el(`seq-body-${i}`).value }));
        say('Saving drafts...', 'white');

        let done;
        saving.set(leadId, new Promise(r => { done = r; }));
        try {
            for (const { seq, subject, body } of rows) {
                const res = await apiFetch(`${API_BASE}/api/sequences`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: seq.id, leadId, email_number: seq.email_number, subject, body }),
                });
                if (!res.ok) throw new Error('Save failed');
                // A new email gets its id straight away, so a save that stops half-way does not add it again
                if (!seq.id) seq.id = (await res.json()).id;
            }
        } catch (e) {
            if (isOpen(mine)) say('Error saving drafts.', 'var(--error)');
            return false;
        } finally { saving.delete(leadId); done(); }

        if (rows.some(({ seq }) => !seq.id)) {
            if (isOpen(mine)) showNotLoaded('Your drafts are saved, but they could not be shown again.');
            return false;
        }
        if (isOpen(mine)) say('Drafts saved successfully.', 'var(--success)');
        return true;
    }

    async function approve() {
        if (isFreeLocked()) { showUpgradeModal('approve_deploy'); return; }
        if (!confirm('Are you sure you want to approve this sequence? It will be drip-fed to the lead automatically.')) return;
        const leadId = currentLeadId, mine = visit;

        // Save first so every step exists as a draft before approval
        if (!(await saveDrafts())) return;

        if (isOpen(mine)) say('Approving Campaign...');
        try {
            const res = await apiFetch(`${API_BASE}/api/sequences/approve`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ leadId }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) loadLeads(); // Refresh underlying leads table
            if (!isOpen(mine)) return;
            if (res.ok) {
                say('Campaign Approved & Deployed! 🚀', 'var(--success)');
                currentSequences.forEach(s => { s.status = 'approved'; });
                saveSequenceBtn.classList.add('hidden');
                approveSequenceBtn.classList.add('hidden');

                // disable inputs
                document.querySelectorAll('input[id^="seq-subject-"], textarea[id^="seq-body-"]').forEach(x => x.disabled = true);
            } else say(data.error ? `Could not approve: ${data.error}` : 'Failed to approve campaign.', 'var(--error)');
        } catch (e) {
            if (isOpen(mine)) say('Network error approving campaign.', 'var(--error)');
        }
    }

    function wireCampaignWindow() {
        templateSelect.addEventListener('change', (e) => {
            const template = availableTemplates.find(t => t.id == e.target.value);
            if (!template || !loaded || approved()) return;
            if (stillSaving()) { templateSelect.value = ''; return; }
            keepTyped();
            // It takes the place of the lead's drafts, number by number. A draft past its end stays
            const steps = JSON.parse(template.steps_json).map(s => ({ ...s, id: currentSequences.find(x => x.email_number === s.email_number)?.id, status: 'draft' }));
            show([...steps, ...currentSequences.filter(x => x.id && !steps.some(s => s.id === x.id))]);
        });

        toggleAiBtn.addEventListener('click', () => {
            if (isFreeLocked()) {
                showUpgradeModal('ai_campaigns');
                return;
            }
            campaignMode = 'ai';
            updateModeUI('ai');
            if (!currentSequences[0]?.id && currentLeadId) return openSequenceModal(currentLeadId);
        });

        toggleManualBtn.addEventListener('click', () => {
            campaignMode = 'manual';
            updateModeUI('manual');
            if (loaded && !currentSequences.length) show([blankStep()]);
        });

        toggleRuleBtn.addEventListener('click', async () => {
            campaignMode = 'rule';
            updateModeUI('rule');
            await loadTemplates();
        });

        addManualStepBtn.addEventListener('click', () => {
            if (!loaded || approved()) return;
            keepTyped();
            show([...currentSequences, { ...blankStep(), email_number: currentSequences.length + 1 }]);
        });

        const close = () => sequenceModal.classList.add('hidden');
        el('close-sequence-modal').addEventListener('click', close);
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sequenceModal.classList.contains('hidden')) close(); });
        saveSequenceBtn.addEventListener('click', saveDrafts);
        approveSequenceBtn.addEventListener('click', approve);
    }

    return { openSequenceModal, wireCampaignWindow };
}
