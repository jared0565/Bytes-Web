// Talking to Stripe, and deciding what a client's subscription means for their plan. No database and no
// settings here: index.js keeps the billing table and changes plans through its own save functions.

// ── Whether payments run ─────────────────────────────────────────────────────
// The key says which Stripe this is: 1 = real money, 0 = Stripe's practice area, null = no usable key.
export function paymentsMode(env) {
    const key = String(env.STRIPE_SECRET_KEY || '');
    return key.includes('_live_') ? 1 : key.includes('_test_') ? 0 : null;
}
// Whether this client can buy a plan now. PAYMENTS (wrangler.toml) is the switch for new purchases only:
// everything an existing subscriber needs depends on the keys alone. In practice anyone can "pay" with
// Stripe's public test card, so only the clients named in STRIPE_TEST_CLIENTS can buy.
export function sellingTo(env, clientId) {
    const mode = paymentsMode(env);
    if (mode === null || !env.STRIPE_WEBHOOK_SECRET) return false;
    if (env.PAYMENTS === 'on') return mode === 1;
    return env.PAYMENTS === 'test' && mode === 0
        && String(env.STRIPE_TEST_CLIENTS || '').split(',').map(s => s.trim()).filter(Boolean).includes(clientId);
}

// ── Requests ─────────────────────────────────────────────────────────────────
// Fixed, so a change to the account's own version never changes what these replies look like
const API_VERSION = '2026-12-16.endive';
// Carries Stripe's status, code and request id, never its message: that can quote an email or a card
export class StripeError extends Error {
    constructor(status, error, requestId) {
        super(`Stripe ${status || 'not reached'} ${[error?.type, error?.code, error?.param, requestId].filter(Boolean).join(' ')}`.trim());
        this.status = status;
        this.code = error?.code || '';
    }
}
export async function stripe(env, method, path, params = {}, idempotencyKey = '') {
    const form = new URLSearchParams(params).toString();
    const inUrl = method === 'GET' && form;
    let res, body = null;
    try {
        res = await fetch(`https://api.stripe.com/v1${path}${inUrl ? `?${form}` : ''}`, {
            method, signal: AbortSignal.timeout(15000), body: method === 'POST' ? form : undefined,
            headers: {
                Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Stripe-Version': API_VERSION,
                ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
                ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
            },
        });
        body = await res.json();
    } catch (err) { throw new StripeError(res?.status || 0, { type: err?.name }); }
    if (!res.ok) throw new StripeError(res.status, body?.error, res.headers.get('Request-Id'));
    return body;
}

// ── Messages from Stripe ─────────────────────────────────────────────────────
// Stripe-Signature: "t=<seconds>,v1=<hex>[,v1=<hex>]": an HMAC-SHA256 of "<t>.<raw body>" with the endpoint's
// secret. There are two v1 values while a secret is being replaced. Anything else is refused.
const MAX_AGE_SECONDS = 5 * 60;
export async function signedByStripe(rawBody, header, secret) {
    const parts = String(header || '').split(',').map(p => p.trim().split('='));
    const t = parts.find(([k]) => k === 't')?.[1] || '';
    if (!secret || !/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > MAX_AGE_SECONDS) return false;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    for (const [k, v] of parts) {
        if (k !== 'v1' || !/^[0-9a-f]{64}$/.test(v || '')) continue;
        const bytes = Uint8Array.from(v.match(/../g), h => parseInt(h, 16));
        if (await crypto.subtle.verify('HMAC', key, bytes, enc.encode(`${t}.${rawBody}`))) return true;
    }
    return false;
}
// The messages that can mean a plan has to change. Each one only says whose subscription to look up.
export const BILLING_EVENTS = new Set([
    'checkout.session.completed', 'invoice.paid', 'invoice.payment_failed',
    'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
    'customer.subscription.paused', 'customer.subscription.resumed',
]);

// ── Prices ───────────────────────────────────────────────────────────────────
// Each price in Stripe has a lookup key, by which it is found for a new sale, and names its plan in its
// metadata (plan=starter). The plan is read from the metadata: a lookup key moves to the new price when a
// price changes, and existing subscribers stay on the old one.
export async function priceFor(env, plan) {
    const { data } = await stripe(env, 'GET', '/prices', { 'lookup_keys[]': `bytesfx_${plan.id}_monthly`, active: 'true', limit: '1' });
    const p = data?.[0];
    const right = p && p.active && p.currency === 'usd' && p.unit_amount === Math.round(plan.price * 100) && p.recurring?.interval === 'month'
        && p.recurring.interval_count === 1 && p.metadata?.plan === plan.id && p.livemode === (paymentsMode(env) === 1);
    return right ? p.id : null;
}

// ── What a customer's subscriptions mean ─────────────────────────────────────
// Being charged, or can be again: no second purchase, no plan change by hand, cancelled before a delete
export const LIVE = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused']);
export const PAID_FOR = new Set(['active', 'trialing', 'past_due']);
export const ENDED = new Set(['canceled', 'incomplete_expired']);

// The customer can have subscriptions for other work. The ones for a plan have a price that names a plan we sell, or
// were sold by our checkout, which marks them, or are the one already on record
const planOf = (item) => item?.price?.metadata?.plan;
export const NO_PLAN = 'the price names no plan';
const named = (sub, order) => (sub.items?.data || []).find(i => order.includes(planOf(i)));
// A plan whose new price names none is still known by its item: `plan_item` is put on the subscription by index.js, from the
// billing table. Only when neither finds it is it the first one, and then nothing may be cancelled on the strength of that
const knownItem = (sub, order) => named(sub, order) || (sub.items?.data || []).find(i => i.id === sub.plan_item);
const planItem = (sub, order) => knownItem(sub, order) || sub.items?.data?.[0];
export const planItemId = (sub, order) => named(sub, order)?.id || sub.plan_item || null;
export const planOn = (sub, order) => planOf(named(sub, order)) || ''; // '' when its price names none
// BytesFX took the plan off this subscription by hand, and other work is still on it
const planGone = (sub, order) => !!sub.plan_item && !knownItem(sub, order);
const isOurs = (sub, row, order) => sub.id === row.subscription_id || !!sub.metadata?.bytesfx_client_id || !!named(sub, order);

// Their plan subscriptions that are over
export const endedPlans = (subs, row, order) => subs.filter(s => ENDED.has(s.status) && isOurs(s, row, order));

// And those that still go on. One that names no plan no longer counts once their plan is on a newer one: it was moved there by
// hand, and what is left on the old one is other work
export const livePlans = (subs, row, order) => {
    const ours = subs.filter(s => isOurs(s, row, order));
    return ours.filter(s => LIVE.has(s.status) && (named(s, order) || !ours.some(t => t.created > s.created && (t.id === row.subscription_id || (LIVE.has(t.status) && named(t, order))))));
};
export const otherPlans = (subs, sub, row, order) => livePlans(subs, row, order).filter(s => s.id !== sub.id && named(s, order));
// Those of them that go on. Once this one is cancelled, another counts only if it is what they have then: paid for, and not over by
// that day
export function plansThatGoOn(subs, sub, row, order) {
    const ends = (s) => subscriptionDates(s, order).cancelAt, mine = ends(sub);
    return otherPlans(subs, sub, row, order).filter(s => (mine ? PAID_FOR.has(s.status) && (!ends(s) || ends(s) > mine + 86400000) : !ends(s)));
}
// What else a client's cancellation touches, or why it can't be done like any other. sub: the one their page shows
//   'gone'  the plan was taken off it by hand, so only other work is left on it. First, whatever else they have: that work is
//           never ended as if it were a plan
//   'plans' another plan of theirs goes on. After a colon, which of them has other monthly work on it: shown, hidden or both
//   'ending' the payment for this one is overdue, and another plan is cancelled already but still runs. ':shown' as above
//   'work'  other monthly work is on it too, and stops with the plan
export function besideOf(subs, sub, row, order) {
    if (!sub || !LIVE.has(sub.status)) return '';
    if (planGone(sub, order)) return 'gone';
    const others = plansThatGoOn(subs, sub, row, order), here = shared(sub), there = others.some(shared);
    if (others.length) return 'plans' + (here && there ? ':both' : here ? ':shown' : there ? ':hidden' : '');
    // Our own button ends an overdue plan at once. One that is cancelled already, but still runs, is what they have then
    if (sub.status === 'past_due' && otherPlans(subs, sub, row, order).some(s => PAID_FOR.has(s.status))) return here ? 'ending:shown' : 'ending';
    return here ? 'work' : '';
}

// subs: every subscription the customer has. row: what the billing table says now. order: plan ids, smallest
// first. Returns { sub, plan } to record (plan null = no paid plan), or { sub: null } when there is nothing to
// record. `problem` is for the log; whatever the reason, it never takes a plan away.
export function readSubscriptions(subs, row, order) {
    const live = livePlans(subs, row, order).sort((a, b) => b.created - a.created);
    const sub = live.find(s => PAID_FOR.has(s.status)) || live[0];
    if (!sub) {
        // The plan goes only when the subscription it came from is seen to have ended
        const last = subs.find(s => s.id === row.subscription_id);
        if (last && ENDED.has(last.status)) return { sub: last, plan: null };
        return { sub: null, problem: row.subscription_id ? 'their subscription was not in Stripe\'s answer' : '' };
    }
    // One with an end date is on its way out: nothing to put right
    const staying = live.filter(s => !subscriptionDates(s, order).cancelAt).length, problem = staying > 1 ? `${staying} subscriptions at once` : '';
    if (!PAID_FOR.has(sub.status)) return { sub, plan: null, problem };
    const plan = planOf(planItem(sub, order));
    if (!order.includes(plan)) return { sub, plan: row.plan, problem: NO_PLAN };
    // While a payment is overdue the client keeps what they had, and does not move up
    const overdueRise = sub.status === 'past_due' && order.indexOf(plan) > order.indexOf(row.plan);
    return { sub, plan: overdueRise ? row.plan : plan, problem };
}
// A move to another plan that is booked for later, which Stripe keeps on a schedule beside the subscription:
// { plan, at }, or null when it holds no move. plan is '' when the price does not name one.
export async function bookedMove(env, sub, order) {
    const schedule = await stripe(env, 'GET', `/subscription_schedules/${sub.schedule}`, { 'expand[]': 'phases.items.price' });
    const next = (schedule.phases || []).filter(p => p.start_date >= schedule.current_phase?.end_date).sort((a, b) => a.start_date - b.start_date)[0];
    if (!next) return null;
    const plan = planOf(next.items?.find(i => order.includes(planOf(i)))) || '';
    return plan && plan === planOf(planItem(sub, order)) ? null : { plan, at: next.start_date * 1000 };
}
// ── A subscription's bills ───────────────────────────────────────────────────
// A bill can hold more than the plan: work that BytesFX billed to the same customer is put on their next bill.
// The list of bills may carry only the first lines of each, so a bill that isn't whole is read again, to its end
export async function billLines(env, bill) {
    const { data = [], has_more: more, total_count: all = data.length } = bill.lines || {};
    if (data.length && !more && all === data.length) return data;
    const lines = [];
    for (let i = 0; i < 10; i++) { // Stripe takes 250 lines at most
        const page = await stripe(env, 'GET', `/invoices/${bill.id}/lines`, { limit: '100', ...(lines.length && { starting_after: lines.at(-1).id }) });
        lines.push(...page.data || []);
        if (!page.has_more) return lines;
    }
    throw new Error('Billing: a bill that does not end');
}
const isMove = (l) => !!l.parent?.[l.parent.type]?.proration; // the difference after a move to another plan
// Other monthly work on the plan's own subscription
export const shared = (sub) => sub.items?.data?.length > 1;
export const hasWork = (sub, order) => shared(sub) || planGone(sub, order);
// Whether a line is for the plan. Work that BytesFX added is not, nor is other monthly work, which may have been taken off the
// subscription since. An earlier plan counts: its price says so. null when the line doesn't say enough
async function forPlan(env, line, sub, order) {
    if (line.parent?.type !== 'subscription_item_details' && !isMove(line)) return false;
    const now = planItem(sub, order), item = line.parent[line.parent.type]?.subscription_item, price = line.pricing?.price_details?.price;
    if (!planGone(sub, order) && ((item && item === now?.id) || (price && price === now?.price?.id))) return knownItem(sub, order) ? true : null;
    return price ? order.includes((await stripe(env, 'GET', `/prices/${price}`)).metadata?.plan) : null;
}
// Nothing on it but the plan
export async function planOnly(env, lines, sub, order) {
    if (!lines.length || shared(sub)) return false;
    for (const l of lines) if (!await forPlan(env, l, sub, order)) return false;
    return true;
}
// In doubt it does: what BytesFX is told is to look
export async function hasPlan(env, lines, sub, order) {
    for (const l of lines) if (await forPlan(env, l, sub, order) !== false) return true;
    return false;
}
// Paid as its subscription ended, or later: from 5 minutes before, for a payment that was on its way. Not longer ago than
// 30 days, because what BytesFX was told is forgotten after 60 (reconcileBilling), and would be told again
export const paidTooLate = (bill, sub) => {
    const paid = bill.status === 'paid' && bill.amount_paid > 0 && bill.status_transitions?.paid_at;
    return !!paid && !!sub.ended_at && paid >= sub.ended_at - 5 * 60 && paid * 1000 > Date.now() - 30 * 86400000;
};
// The bills for the month that is running, or that was when it ended, whatever Stripe says they were made for
export async function monthBills(env, bills, sub, order) {
    const end = planItem(sub, order)?.current_period_end;
    const found = [];
    for (const b of bills) {
        for (const l of (await billLines(env, b)).filter(l => !isMove(l) && l.period?.end >= end)) {
            // In doubt it counts: a month that was paid is never taken away
            if (await forPlan(env, l, sub, order) !== false) { found.push(b); break; }
        }
    }
    return found;
}

export function subscriptionDates(sub, order) {
    const end = (planItem(sub, order)?.current_period_end || 0) * 1000;
    return { periodEnd: end, cancelAt: sub.cancel_at ? sub.cancel_at * 1000 : sub.cancel_at_period_end ? end : 0 };
}
