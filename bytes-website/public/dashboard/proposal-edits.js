// Edits to a proposal draft that are not saved yet, by lead. The lead's details are drawn again every
// minute and each time they are opened, and the box would then show the saved draft: the edit is kept
// here and put back. `saved` is the draft as the server has it.
// The server trims what it saves, so spaces at the ends are no difference
const plain = (s) => String(s ?? '').replace(/\r\n/g, '\n').trim();
const same = (a, b) => plain(a) === plain(b);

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
