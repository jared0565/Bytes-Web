// The note under a Bot Mode picker. A module, so the tests import it; modules.js hands it to main.js.
export const CB_MODE_NOTES = {
    scripted: 'Guided questions, no AI in the chat: what they need (from the services list), name and email, then timeline and budget. 400 messages a day. The AI model below is not used.',
    ai: 'Replies are written by the AI model below. 2,000 messages a day; premium models need AI Plus.',
    ai_plus: 'AI replies with a higher limit (5,000 messages a day) and premium models.',
};
// For a client whose model is hidden (Manage Clients): there is no "AI model below" on their page, and
// no word of premium models, which an admin chooses and a plan does not give
export const CB_MODE_NOTES_MODEL_HIDDEN = {
    scripted: 'Guided questions, no AI in the chat: what they need (from the services list), name and email, then timeline and budget. 400 messages a day.',
    ai: 'Replies are written by an AI model. 2,000 messages a day.',
    ai_plus: 'Replies are written by an AI model, with a higher limit: 5,000 messages a day.',
};
export function cbModeNote(mode, modelHidden) {
    return (modelHidden && CB_MODE_NOTES_MODEL_HIDDEN[mode]) || CB_MODE_NOTES[mode] || '';
}
