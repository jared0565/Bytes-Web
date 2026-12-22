// Which plan an upgrade button offers. It is never the plan the client already has: the plan that has
// the feature they pressed on, or the next one up when their own plan already has it (a Starter client
// who needs more websites is offered Pro). null means there is nothing above their plan.
const ORDER = ['free', 'starter', 'pro', 'business', 'enterprise'];

export function upgradeTarget(current, needed = 'starter') {
    if (current === 'agency') return null; // admins are not on a plan
    const next = Math.max(ORDER.indexOf(current), 0) + 1;
    return ORDER[Math.max(next, ORDER.indexOf(needed))] || null;
}
