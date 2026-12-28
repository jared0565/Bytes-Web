// Plan & billing: a client's own plan, how it is paid for, and the plans they can move to. Cards, invoices and
// the last word on every change are on Stripe's own pages: this page says what a change means, then opens them.
//
// The server decides what a client may do (GET /api/billing). Two rules here: the page says that a plan is on
// only after the server has said so, and what a smaller plan takes away is shown before Stripe's page is opened,
// because Stripe's page can't show it. One change is made here and not at Stripe: ending a plan whose payment is overdue.
// A module, so the tests import it. main.js calls makeBillingPage (handed over by modules.js).
import { keepAfterSignin } from './account.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[ch]);
const num = (n) => Number(n).toLocaleString('en-GB');
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const sites = (n) => (n === -1 ? 'Unlimited websites' : `${num(n)} website${n === 1 ? '' : 's'}`);
const list = (lines) => `<ul class="bill-list">${lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`;

// What one chat and one visitor may do, the same on every plan. Also on the pricing section (src/plans-html.js)
export const chatLimits = ({ chat: c }) => `In each chat, a visitor can send up to ${num(c.messages)} messages of up to ${num(c.messageChars)} characters each. One visitor can send up to ${num(c.visitorMessagesPerDay)} messages a day and become up to ${num(c.visitorLeadsPerHour)} new leads an hour. People who share an internet connection can count as one visitor. These limits are the same on every plan.`;

// What `to` has that `from` does not, both from plans.json
export function addedLines(from, to, data) {
    const mode = data.modes[to.mode], was = data.modes[from.mode], more = [];
    if (from.mode === 'scripted' && to.mode !== 'scripted') more.push('AI chatbot that answers questions about your business and qualifies leads');
    if (mode.dailyMessages > was.dailyMessages) more.push(`${num(mode.dailyMessages)} chatbot messages a day`);
    if (to.domains !== from.domains) more.push(sites(to.domains));
    if (from.leadsPerDay != null && to.leadsPerDay == null) more.push('Unlimited leads in your dashboard');
    if (to.aiFollowUps && !from.aiFollowUps) more.push('AI email follow-ups, proposals and campaigns');
    if (to.removeBadge && !from.removeBadge) more.push('No “Powered by BytesFX” badge');
    if (to.whiteLabel && !from.whiteLabel) more.push('Your own bot name, colour and picture');
    if (to.price === null && from.price !== null) more.push('Setup done with you');
    return more;
}

// What a move to a smaller plan does to this client, from the server's list
export function lostLines(lost, data) {
    const out = [], n = lost.websites?.length;
    if (n) out.push(`${sites(n)} ${n === 1 ? 'stops' : 'stop'} showing the chatbot: ${lost.websites.join(', ')}`);
    if (lost.mode) out.push(lost.mode === 'scripted' ? `No AI replies: the chatbot asks set questions, up to ${num(data.modes.scripted.dailyMessages)} messages a day` : `The chatbot's limit goes down to ${num(data.modes[lost.mode].dailyMessages)} messages a day`);
    if (lost.aiOn) out.push('The chatbot switches to AI replies. It asks set questions now');
    if (lost.aiFollowUps) out.push('No AI email follow-ups, proposals or campaigns');
    if (lost.badge) out.push('The “Powered by BytesFX” badge comes back');
    if (lost.branding) out.push('Your own bot name, colour and picture are removed');
    if (lost.leads) {
        const { perDay, contacts, have } = lost.leads;
        out.push(`Up to ${num(perDay)} new leads a day and ${num(contacts)} in total. Any more are kept locked for 90 days${have >= contacts ? `. You have ${num(have)} leads, so every new one is locked` : ''}`);
    }
    return out;
}

// The page for one answer from the server. waiting: '' | 'wait' (back from paying, not confirmed yet) | 'long' (the same,
// and the page has stopped asking) | 'slow' (a change still not finished when the page stopped asking)
export function billingHtml({ b, data, waiting, contactUrl }) {
    const planOf = (id) => data.plans.find(p => p.id === id), nameOf = (id) => esc(planOf(id)?.name || id);
    const button = (act, label, { plan = '', main = false } = {}) => `<button type="button" class="${main ? 'btn btn-primary' : 'cl-btn'}" data-act="${act}"${plan ? ` data-plan="${plan}"` : ''}>${label}</button>`;
    const contact = (label, plan = '') => `<a class="cl-btn" href="${esc(contactUrl(plan))}" target="_blank" rel="noopener">${label}</a>`;
    const write = `<a class="bill-a" href="${esc(contactUrl(''))}" target="_blank" rel="noopener">contact us</a>`;
    const price = (p) => `${esc(data.currency)}${num(p.price)} a month`;
    const now = planOf(b.plan) || planOf('free'), name = nameOf(b.plan), ends = b.cancelAt || 0;
    // Stripe takes a change to a subscription only while nothing is owed, ending or already booked
    const steady = b.subscribed && b.manage && !b.settling && b.status === 'active' && !ends && !b.next;

    // ── Their plan ──
    let says = '', action = '', alert = false;
    const manage = (label = 'Manage billing', main = false) => (b.manage ? button('manage', label, { main }) : '');
    const stop = button('move', 'Cancel the subscription', { plan: 'free' });
    const moving = !b.next ? '' : b.next.plan ? `You move to ${nameOf(b.next.plan)}${b.next.at ? ` on ${day(b.next.at)}` : ''}.` : 'A change to your plan is booked. Manage billing shows it.';
    if (waiting === 'wait') says = 'Waiting for Stripe to confirm your payment. This page updates by itself.';
    else if (waiting === 'long') {
        says = 'Stripe hasn\'t confirmed the payment yet. If you paid, don\'t pay again: your plan switches on by itself as soon as it does. If it hasn\'t within an hour, ' + write + '.';
        action = button('check', 'Check again');
    } else if (b.settling) {
        says = waiting ? `Your plan is still being updated. If that takes more than an hour, ${write}.` : 'Your plan is being updated. This page updates by itself.';
        action = (waiting ? button('check', 'Check again') : '') + manage();
    }
    else if (b.byHand) { says = 'BytesFX looks after this plan for you. Contact us to change it.'; action = contact('Contact us'); }
    else if (b.subscribed && !b.manage) { says = 'You have a subscription, but it can\'t be managed here right now. Contact us if you want to change it.'; action = contact('Contact us'); }
    else if (b.subscribed && b.status === 'past_due' && ends) { alert = true; says = `Your last payment didn't go through, and your plan is cancelled. You move to Free on ${day(ends)}, or sooner if the payment keeps failing.`; action = manage(); }
    else if (b.subscribed && b.status === 'past_due') { alert = true; says = `Your last payment didn't go through. You keep ${name} while Stripe tries again. Update your card to stay on it.${b.next ? ` ${moving}` : ''}`; action = manage('Update card', true); }
    else if (b.subscribed && ends && ['unpaid', 'paused'].includes(b.status)) { says = `You're on the Free plan. Your subscription is cancelled and ends on ${day(ends)}.`; action = manage(); }
    else if (b.subscribed && b.status === 'unpaid') { alert = true; says = 'Your last payment didn\'t go through, so you\'re on the Free plan. Pay the open invoice to get your plan back.'; action = manage('Pay the invoice', true) + stop; }
    else if (b.subscribed && b.status === 'paused') { alert = true; says = 'Your subscription is paused, so you\'re on the Free plan.'; action = manage() + stop; }
    else if (b.subscribed && ends) { says = `You keep ${name} until ${day(ends)}, then move to Free. To stay on ${name}, renew it in Manage billing.`; action = manage(); }
    else if (b.subscribed && b.next) {
        says = moving + (b.next.plan ? ` To stay on ${name}, open Manage billing, choose your plan, then Update plan, then Cancel change.` : '');
        action = manage();
    } else if (b.subscribed) { says = b.periodEnd ? `Renews on ${day(b.periodEnd)}.` : ''; action = manage(); }
    else {
        says = b.inTrial ? 'Your AI trial is on. Websites, leads and the badge follow the Free plan\'s limits.' : 'No payment, no end date.';
        action = manage('See past invoices');
        if (!b.canBuy) { says += ' Other plans can\'t be bought here right now. Contact us to change your plan.'; action += contact('Contact us'); }
    }
    const has = [`${data.modes[now.mode].name} chatbot, ${num(data.modes[now.mode].dailyMessages)} messages a day`, sites(now.domains),
        now.leadsPerDay == null ? 'Unlimited leads' : `${num(now.leadsPerDay)} leads a day, ${num(now.contacts)} in total`];
    const cards = [`
        <div class="glass-panel acc-card" id="bill-now">
            <div class="bill-head">
                <div class="bill-head-text">
                    <h3 class="bill-plan">${name}${b.inTrial ? ' plan, on trial' : ' plan'}</h3>
                    <p class="bill-says${alert ? ' is-alert' : ''}">${says}</p>
                </div>
                ${action ? `<div class="bill-act">${action}</div>` : ''}
            </div>
            ${b.inTrial ? '' : `<p class="bill-has">${has.map(esc).join('<span aria-hidden="true"> · </span>')}</p>`}
            <p class="bill-note">${esc(chatLimits(data))}</p>
        </div>`];
    if (waiting || b.settling) return cards.join('');

    // ── Plans above it ──
    const above = data.plans.slice(data.plans.indexOf(now) + 1);
    if ((b.canBuy || steady) && above.length) {
        const row = (p, i) => `
            <li class="bill-row">
                <div class="bill-row-head"><h4>${esc(p.name)}</h4><p>${p.price === null ? 'Price on request' : price(p)}</p></div>
                <div>${i ? `<p class="bill-note">Everything in ${esc(above[i - 1].name)}, and:</p>` : ''}${list(addedLines(above[i - 1] || now, p, data))}</div>
                <div class="bill-act">${p.price === null ? contact('Talk to us', p.id)
        : button(b.canBuy ? 'buy' : 'move', `Upgrade to ${esc(p.name)}${b.inTrial ? ' and pay today' : ''}`, { plan: p.id, main: !!p.featured || above[0] === p && !above.some(x => x.featured) })}</div>
            </li>`;
        cards.push(`
        <div class="glass-panel acc-card">
            <h3 class="acc-title">What a larger plan adds</h3>
            <p class="bill-note">${b.canBuy ? `${b.inTrial ? 'Your trial ends when you pay, and the plan starts at once. ' : ''}Chatbot plan prices are in US dollars. The price shown is the total you pay us. We don't add VAT at the moment. You pay each month. Cancel any time and keep the plan until the month you've paid for ends. We refund your first payment in full if you ask within 14 days.`
        : 'The larger plan starts at once. Stripe shows you the difference to pay before you confirm.'}</p>
            <ul class="bill-rows">${above.map(row).join('')}</ul>
        </div>`);
    }

    // ── Plans below it: what each takes away, then the way there ──
    const leaving = ends ? 'free' : b.next?.plan || '';
    const below = b.smaller.filter(x => (leaving ? x.plan === leaving : steady || (b.manage && b.status === 'past_due' && x.plan === 'free')));
    const changes = (x) => { const lines = lostLines(x.lost, data); return lines.length ? list(lines) : '<p class="bill-note">Nothing you use now changes.</p>'; };
    // Settings the move removes. Everything else is back with the plan
    const again = ({ websites, badge, branding }) => (websites || badge || branding ? '<p class="bill-note">Websites, badge and bot settings that are removed don\'t come back by themselves if you move up again later.</p>' : '');
    const whatChanges = () => `
        <div class="glass-panel acc-card">
            <h3 class="acc-title">What changes on ${nameOf(leaving)}</h3>
            ${changes(below[0])}
        </div>`;
    // Overdue: b.cancel is what cancelling does now, from the server ('now', 'later', 'other', 'shared', or '' when it can't tell)
    const overdue = b.manage && b.subscribed && b.status === 'past_due';
    if (overdue && b.cancel === 'now') {
        const free = b.smaller.find(x => x.plan === 'free'), what = b.plan === 'free' ? 'subscription' : `${name} plan`;
        if (below.length && leaving && leaving !== 'free') cards.push(whatChanges());
        cards.push(`
        <div class="glass-panel acc-card">
            <h3 class="acc-title">${ends ? 'End your plan now' : 'Cancel'}</h3>
            <p class="bill-note">Cancelling ends your ${what} now, not at the end of the month.</p>
            <details class="bill-down">
                <summary>Cancel and move to Free</summary>
                <div class="bill-down-body">${free ? changes(free) + again(free.lost) : ''}<p class="bill-note">You won't owe the plan fee for this month. This can't be undone.${b.selling ? ' You can buy a plan again.' : ''}</p>${button('end', 'Cancel my plan now')}</div>
            </details>
        </div>`);
    } else if (overdue && b.cancel != null && (['other', 'shared'].includes(b.cancel) || b.next || ends)) {
        // Stripe's page can't cancel these
        if (below.length && leaving) cards.push(whatChanges());
        cards.push(`
        <div class="glass-panel acc-card">
            <h3 class="acc-title">Cancel</h3>
            <p class="bill-note">${{ other: 'You have two plans. Contact us to cancel one of them.', shared: 'Your plan is billed together with other work. Contact us to cancel it.' }[b.cancel] || (ends ? 'To end it sooner, contact us.' : 'To cancel, contact us.')}</p>
            <div class="bill-act">${contact('Contact us')}</div>
        </div>`);
    } else if (below.length && leaving) cards.push(whatChanges());
    else if (below.length) {
        cards.push(`
        <div class="glass-panel acc-card">
            <h3 class="acc-title">${below.length > 1 ? 'Move to a smaller plan, or cancel' : 'Cancel'}</h3>
            <p class="bill-note">${b.status === 'past_due' ? 'Open the plan to see what changes for you.' : `You keep ${name} until ${b.periodEnd ? day(b.periodEnd) : 'the month you\'ve paid for ends'}. Open a plan to see what changes for you after that.`}</p>
            ${below.map(x => `<details class="bill-down">
                <summary>${x.plan === 'free' ? 'Cancel and move to Free' : `${nameOf(x.plan)}, ${price(planOf(x.plan))}`}</summary>
                <div class="bill-down-body">${changes(x)}${again(x.lost)}${button('move', x.plan === 'free' ? 'Cancel my plan' : `Move to ${nameOf(x.plan)}`, { plan: x.plan })}</div>
            </details>`).join('')}
        </div>`);
    }
    return cards.join('');
}

// Stripe sends the client back to the dashboard with ?billing=done, cancelled or back. It is kept the way "sign
// in again" is (for 15 minutes), so that it is still known if they have to sign in first, and taken out of the
// address, so a reload doesn't tell the same news twice.
export function keepBillingReturn({ location, history, localStorage }) {
    const url = new URL(location.href), how = url.searchParams.get('billing');
    if (!['done', 'cancelled', 'back'].includes(how)) return;
    keepAfterSignin(localStorage, `billing-${how}`);
    url.searchParams.delete('billing');
    history.replaceState(null, '', url);
}

// How long to wait before each new look, back from paying: about a minute in all
const LOOKS = [2000, 3000, 5000, 5000, 10000, 15000, 20000];

export function makeBillingPage(page) {
    const { document, window, apiFetch, API_BASE, go, contactUrl, onChange, setTimeout } = page;
    const el = (id) => document.getElementById(id);
    const body = el('billing-body');
    let b = null, data = null, waiting = '', following = false, cameBack = '', busy = false, drawn = '', asked = 0;

    const say = (text) => { el('billing-status').textContent = text; };
    const fault = (text) => { el('billing-error').textContent = text; };
    function draw(again = false) {
        if (!b || busy) return;
        const html = billingHtml({ b, data, waiting, contactUrl });
        if (html === drawn && !again) return; // left alone, a plan that is open stays open
        body.innerHTML = drawn = html;
    }
    // Looks the client up, asking Stripe too if told to. False when there is no answer. Only the newest question's
    // answer is used
    async function load(check = false) {
        const mine = ++asked;
        let fresh;
        try {
            const res = await apiFetch(`${API_BASE}/api/billing${check ? '?check=1' : ''}`);
            if (!res.ok) throw new Error(String(res.status));
            fresh = await res.json();
            data ||= await page.loadPlans();
        } catch { return false; }
        if (mine !== asked) return true;
        b = fresh;
        const banner = el('billing-banner'), owes = b.subscribed && b.manage && !b.cancelAt && ['past_due', 'unpaid'].includes(b.status);
        banner.hidden = !owes;
        if (owes) el('billing-banner-text').textContent = b.status === 'past_due' ? 'Update your card to keep your plan.' : 'You\'re on the Free plan until the open invoice is paid.';
        onChange(b);
        return true;
    }
    function notLoaded() {
        if (b) return;
        drawn = '';
        body.innerHTML = '<div class="glass-panel acc-card"><p class="bill-says">Your plan couldn\'t be loaded. Check your connection and try again.</p><div class="bill-act"><button type="button" class="cl-btn" data-act="reload">Try again</button></div></div>';
    }
    const show = () => { if (b) draw(); else notLoaded(); };
    // Looks again until a change is finished. paid: back from paying, so there has to be a subscription too. The plan
    // is on when the server says so, not before
    async function follow(paid, look = 0) {
        following = true;
        await load(true);
        const done = b && (!b.show || (!b.settling && (b.subscribed || !paid))), more = !done && look < LOOKS.length;
        waiting = done ? '' : paid ? (more ? 'wait' : 'long') : more ? '' : 'slow';
        show();
        if (more) { setTimeout(() => follow(paid, look + 1), LOOKS[look]); return; }
        following = false;
        if (paid && done && b.show && b.status === 'active') say(`Your ${data.plans.find(p => p.id === b.plan)?.name || ''} plan is on.`);
    }
    async function open() {
        const how = cameBack;
        cameBack = '';
        if (following) { await load(true); return show(); } // it goes on by itself: only one more look
        say(''); fault('');
        if (how === 'done') { waiting = 'wait'; return follow(true); }
        waiting = '';
        draw();
        await load(!!how);
        show();
        if (b?.settling) return follow(false);
        if (how === 'cancelled' && b?.show && !b.subscribed) say('You left the payment page. Nothing was charged.');
    }
    // To one of Stripe's pages. The buttons stay off while the browser leaves
    async function leave(btn, path, what) {
        if (busy) return;
        busy = true;
        const label = btn.textContent, all = [...body.querySelectorAll('button')];
        fault(''); say('');
        all.forEach(x => { x.disabled = true; });
        btn.textContent = 'Opening Stripe…';
        let wrong = '', status = 0, cancel;
        try {
            const res = await apiFetch(`${API_BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(what) });
            const answer = await res.json().catch(() => ({}));
            status = res.status;
            if (res.ok && answer.url) {
                go(answer.url);
                // Still here after a while: they stopped the browser. The buttons come back
                setTimeout(() => { busy = false; draw(true); }, 10000);
                return;
            }
            wrong = answer.error || 'That didn\'t work. Please try again in a minute.';
            cancel = answer.cancel;
        } catch { wrong = 'That didn\'t work. Check your connection and try again.'; }
        busy = false;
        all.forEach(x => { x.disabled = false; });
        btn.textContent = label;
        fault(wrong);
        if (status === 409) await load(true); // something has changed since the page was drawn
        if (cancel && b.status === 'past_due') b = { ...b, cancel }; // what cancelling does, when the page didn't know
        draw();
        refocus(btn);
    }
    // Ends an overdue plan. Whatever the answer, the server is asked where things stand before anything is said: the answer
    // can be lost, and the plan can have ended all the same
    async function end(btn) {
        if (busy) return;
        busy = true;
        const label = btn.textContent, all = [...body.querySelectorAll('button')];
        fault(''); say('');
        all.forEach(x => { x.disabled = true; });
        btn.textContent = 'Cancelling…';
        let answer = null, refused = '';
        try {
            const res = await apiFetch(`${API_BASE}/api/billing/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            answer = await res.json();
            if (!res.ok) refused = answer.error || '';
        } catch { answer = null; }
        let gone = false;
        for (let look = 0; ; look++) {
            const fresh = await load(true);
            gone = fresh && !b.subscribed && !b.settling;
            if (gone || refused || look === 5) break;
            await new Promise(r => setTimeout(r, LOOKS[look]));
        }
        busy = false;
        all.forEach(x => { x.disabled = false; });
        btn.textContent = label;
        draw(true);
        const money = { void: ' You don\'t owe the plan fee for this month.', paid: ' Your payment went through at the same moment. We\'ll refund the plan fee.',
            mixed: ' Your last bill also has other work on it. We\'ll contact you about it.' };
        if (gone) say(`Your plan has ended.${money[answer?.bill] || ''}`);
        else if (answer?.ended) say('Your plan has ended. This page shows it soon.');
        else fault(refused || 'We couldn\'t confirm that your plan was cancelled. Look at this page again in a minute.');
        refocus(btn);
    }
    // A button that was pressed and is gone takes the keyboard's place with it: the page has it then
    const refocus = (btn) => (btn.isConnected === false ? body : btn).focus();
    function act(btn) {
        const { act: what, plan } = btn.dataset;
        if (what === 'buy') return leave(btn, '/api/billing/checkout', { plan });
        if (what === 'move') return leave(btn, '/api/billing/portal', { plan });
        if (what === 'end') return end(btn);
        if (what === 'manage') return leave(btn, '/api/billing/portal', {});
        if (what === 'check') {
            const paid = waiting === 'long';
            waiting = paid ? 'wait' : '';
            draw(); refocus(btn);
            return follow(paid);
        }
        if (what === 'reload') return open().then(() => refocus(btn));
    }
    body.addEventListener('click', (e) => { const btn = e.target.closest('[data-act]'); if (btn) return act(btn); });
    // The browser's Back button can bring the page back as it was left, with its buttons off
    window.addEventListener('pageshow', (e) => { if (e.persisted && busy) { busy = false; draw(true); load(true).then(() => draw()); } });

    return {
        start: () => load(), open,
        expect: (how) => { cameBack = how; },
        // Whether an "Upgrade" button should lead here. Everyone else's goes on to the website, as before
        takes: (plan) => !!b && plan !== 'enterprise' && (b.canBuy || (b.subscribed && b.manage)),
    };
}
