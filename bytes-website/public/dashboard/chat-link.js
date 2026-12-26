// The email about a returning customer links to their chat: /dashboard/?view=chat-<id of one of its messages>. The link is
// kept while the reader signs in, whichever way they do it (for 15 minutes, in this browser), and Chat Logs then opens that
// chat, however old it is.
// A module, so the tests import it. main.js calls these by name (handed over by modules.js).
import { AFTER_SIGNIN_KEY, keepAfterSignin } from './account.js';

/** @param {string | null | undefined} view @returns {string | null} the message's id */
export const linkedMessage = (view) => /^chat-(\d{1,15})$/.exec(view || '')?.[1] ?? null;

// Noted before anything signs the reader in, and taken out of the address bar. Twice: for this tab, so that two links in two
// tabs don't change places, and for the browser, because a sign-in link sent by email opens in a tab of its own
export function keepChatLink({ location, history, localStorage, sessionStorage }) {
    const url = new URL(location.href), view = url.searchParams.get('view');
    if (!linkedMessage(view)) return;
    sessionStorage.setItem('pendingView', view);
    keepAfterSignin(localStorage, view);
    url.searchParams.delete('view');
    history.replaceState(null, '', url);
}

// This tab has opened its own link: the shared copy of it is used up. Anything else that waits there is another tab's
export function forgetShared(localStorage, view) {
    try { if (JSON.parse(localStorage.getItem(AFTER_SIGNIN_KEY))?.view === view) localStorage.removeItem(AFTER_SIGNIN_KEY); } catch { /* not ours to mend */ }
}

// The chat, or a note that says why it can't be shown (gone: it was deleted)
export async function loadLinkedChat(apiFetch, API_BASE, id) {
    try {
        const res = await apiFetch(`${API_BASE}/api/conversations/${id}`);
        if (res.ok) return { chat: await res.json() };
        if (res.status === 404) return { gone: true, note: 'The chat from your email is no longer here. It may have been deleted.' };
    } catch { /* said below */ }
    return { note: 'The chat from your email could not be opened. Open the link in the email again.' };
}
