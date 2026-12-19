// A box that stops at its limit (maxlength) cuts a long paste, and ignores typing at the limit, without a
// sound. While such a box is full and in use, a quiet line under it says what the limit is.
//
// The line is the empty <p id="<box id>-limit"> under each box in index.html. It shows on a change that fills
// the box and on clicking into a box that is already full (typing at the limit sends no event, and neither
// does a value the page fills in). It goes when the box is left, so it can never sit under a value filled in
// later, such as the next client opened in the same drawer. The number is the box's own maxlength.

// [box id, what the box holds]
export const LIMIT_NOTES = [
    ['settings-company-name', 'Company names'],
    ['site-company-name', 'Company names'],
    ['config-company-name', 'Company names'],
    ['settings-wl-name', 'Bot names'],
    ['config-widget-name', 'Bot names'],
    ['acc-name', 'Names'],
    ['site-mail-from-name', 'Names'],
];

export function wireLimitNotes(doc) {
    for (const [id, what] of LIMIT_NOTES) {
        const box = doc.getElementById(id), note = doc.getElementById(`${id}-limit`);
        if (!box || !note) continue;
        const show = (full) => {
            note.textContent = full ? `${what} can be up to ${box.maxLength} characters.` : '';
            note.hidden = !full;
        };
        // maxLength is -1 on a box with no limit, where nothing is ever cut
        const update = () => show(box.maxLength > 0 && box.value.length >= box.maxLength);
        box.addEventListener('input', update);
        box.addEventListener('focus', update);
        box.addEventListener('blur', () => show(false));
    }
}
