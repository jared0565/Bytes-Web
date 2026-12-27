// Edits to a proposal draft that are not saved yet, by lead. The lead's details are drawn again every
// minute and each time they are opened, and the box would then show the saved draft: the edit is kept
// here and put back. `saved` is the draft as the server has it.
// The server trims what it saves, so spaces at the ends are no difference
const plain = (s) => String(s ?? '').replace(/\r\n/g, '\n').trim();
const same = (a, b) => plain(a) === plain(b);

// What the buttons say. AI writes proposals on a trial and on paid plans; on the Free plan (`locked`) a draft is a template.
// An admin's leads belong to clients on any plan, so there it isn't said which it will be.
export function proposalWords(locked, admin = false) {
    if (locked) return {
        hint: "Puts what they've told you into a template, for you to finish and send. AI writes them on a paid plan.",
        redraft: 'Start again from the template', replace: 'Replace this draft with the template? Your edits will be lost.',
    };
    const hint = "Writes one from what they've told you, for you to review before anything is sent.";
    if (admin) return { hint, redraft: 'Draft it again', replace: 'Replace this draft with a new one? Your edits will be lost.' };
    return { hint, redraft: 'Redraft with AI', replace: 'Replace this draft with a new AI draft? Your edits will be lost.' };
}

export function makeProposalEdits() {
    const kept = new Map();
    return {
        note(leadId, text, saved) {
            const id = String(leadId);
            if (same(text, saved)) kept.delete(id);
            else kept.set(id, { text, saved: kept.get(id)?.saved ?? saved });
        },
        // The text to put back, or null. `changed`: someone (or the AI) saved another draft since
        get(leadId, saved) {
            const edit = kept.get(String(leadId));
            // The server has it after all (a send that failed still saves the text)
            if (edit && same(edit.text, saved)) { kept.delete(String(leadId)); return null; }
            return edit ? { text: edit.text, changed: !same(edit.saved, saved) } : null;
        },
        forget(leadId) { kept.delete(String(leadId)); },
        any: () => kept.size > 0,
    };
}
