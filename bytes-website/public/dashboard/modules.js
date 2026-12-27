// The dashboard's modules, handed to main.js. main.js is a plain script that calls these by name, so
// each one is put on the window. index.html loads this file before main.js, and both are deferred:
// deferred scripts run in page order, so the names are there when main.js starts.
import { formatPrice, modelPriceNotes, modelMoveNote } from './model-prices.js';
import { fillModelSelect, fillFallbackSelect } from './model-pickers.js';
import { CB_MODE_NOTES, CB_MODE_NOTES_MODEL_HIDDEN, cbModeNote } from './mode-notes.js';
import { makeSigninLink } from './signin-link.js';
import { makeSiteForm } from './site-form.js';
import { makeClientForms } from './client-forms.js';
import { makeClientEditor } from './client-editor.js';
import { makeDeviceForget } from './device-forget.js';
import { makeAccountPage, makeCodesPanel, wireAvatarMenu, setRecoveryInput, wireCodeBoxes, takeAfterSigninView } from './account.js';
import { makeResetRequest, makeResetDecision } from './twofa-reset.js';
import { wireLimitNotes, clearLimitNotes } from './limit-notes.js';
import { makeCampaignWindow } from './campaign-window.js';
import { makeDomainList } from './domain-list.js';
import { makeProposalEdits, proposalWords } from './proposal-edits.js';
import { upgradeTarget } from './upgrade-links.js';
import { makeAiCosts } from './ai-costs.js';
import { makeFindPerson } from './find-person.js';
import { keepChatLink, linkedMessage, loadLinkedChat, forgetShared } from './chat-link.js';
import { makeBillingPage, keepBillingReturn } from './billing-page.js';
import { budgetAmount, budgetCurrency } from './budget.js';
import { makeClientDelete, mcUnfinishedChip } from './client-delete.js';
import { emailStatus, makeLockedNote } from './locked-leads.js';

Object.assign(window, {
    formatPrice, modelPriceNotes, modelMoveNote, fillModelSelect, fillFallbackSelect,
    CB_MODE_NOTES, CB_MODE_NOTES_MODEL_HIDDEN, cbModeNote, makeSigninLink, makeSiteForm, makeClientForms,
    makeClientEditor, makeDeviceForget, makeAccountPage, makeCodesPanel, wireAvatarMenu, setRecoveryInput, takeAfterSigninView,
    makeResetRequest, makeResetDecision, wireLimitNotes, clearLimitNotes, wireCodeBoxes,
    makeCampaignWindow, makeDomainList, makeProposalEdits, proposalWords, upgradeTarget, makeBillingPage, keepBillingReturn, makeAiCosts, makeFindPerson,
    keepChatLink, linkedMessage, loadLinkedChat, forgetShared, budgetAmount, budgetCurrency,
    makeClientDelete, mcUnfinishedChip, emailStatus, makeLockedNote,
});
