// A box that stops at its limit (maxlength) cuts a long paste, and ignores typing at the limit, without a
// sound. While such a box is full, a quiet line under it says what the limit is.
//
// The line is the empty <p id="<box id>-limit"> under each box in index.html. It shows on a change that fills
// the box and on clicking into a box that is already full (typing at the limit sends no event, and neither
// does a value the page fills in). It goes when the name is made shorter. The number is the box's own maxlength.
//
// It does NOT go when the box is left. Leaving a box starts with the press on whatever is clicked next; a
// line taken away at that moment moves everything below it up under the mouse, and the press misses its
// button (a click on Save was lost that way). A line may only go at a moment that is not inside a press.
//
// A value the page fills in later sends no event, so main.js calls clearLimitNotes when the page moves on
// (another view, a client's drawer opening): no line stays under the next client's name.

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

// The page has moved on: every line goes. A box that is still full says its limit again when it is used.
export function clearLimitNotes(doc) {
    for (const [id] of LIMIT_NOTES) {
        const note = doc.getElementById(`${id}-limit`);
        if (!note) continue;
        note.textContent = '';
        note.hidden = true;
    }
}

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
    }
}
