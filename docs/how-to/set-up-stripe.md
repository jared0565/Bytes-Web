# Set up Stripe

How to switch on payment for Starter, Pro and Business. Do it all in a Stripe **sandbox** (the practice area) first, then
again in live mode. How it works is in the [knowledge base, section 6](../knowledge-base.md#6-plans-bot-modes-and-limits).

**Status, 30 Dec 2026:** everything under "Practise" was checked in a sandbox, except what is marked "tests only",
and what real Stripe did differently is fixed. The test clients are deleted, so nobody can buy. Live mode is not set up yet.

## In Stripe

1. **Prices.** Make one product each for Starter, Pro and Business. Give each a monthly price that matches
   `bytes-website/public/plans.json`. Choose **USD** each time: the form starts in the account's own currency. The lookup key is
   under "Additional options". The metadata goes on the **price**, not the product: save the product, open its price, then
   "Edit metadata".

   | Plan | Lookup key | Metadata |
   |---|---|---|
   | Starter | `bytesfx_starter_monthly` | `plan` = `starter` |
   | Pro | `bytesfx_pro_monthly` | `plan` = `pro` |
   | Business | `bytesfx_business_monthly` | `plan` = `business` |

   Give all three the same "Include tax in price" setting. Its default can differ from one form to the next.

2. **Public details.** Set the addresses of the terms of service and the privacy policy. The payment page asks clients to
   accept the terms, and Stripe refuses to open it without that address. Stripe's pages link to the policy.
3. **Customer portal.** Let clients update their card, see invoices, switch between the three prices, and cancel **at the
   end of the billing period**. Charge the difference for a move up straight away. Schedule a move down for the end of
   the billing period. Switch **Pause** off: it can start switched on. Leave switching on, although "Manage billing" doesn't show it:
   our own buttons need it. The site makes its own copy of these settings without it, and copies a change within a day.
4. **Failed payments.** Retry for two weeks (the setting can start at three), then **cancel the subscription**. Switch on
   Stripe's own emails for failed card payments and expiring cards. For updating a card, choose "Link to a Stripe-hosted page".
   Leave invoices as they are when every retry fails. Marking them uncollectible still lets the client pay. The code voids
   them instead, once the subscription has ended.
5. **Webhook endpoint.** `https://crm-api.bmorris0565.workers.dev/api/webhooks/stripe`, with these events:
   `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, and `customer.subscription.` followed by
   `created`, `updated`, `deleted`, `paused` and `resumed`. Choose the **Snapshot** payload style, and the API version in
   `src/stripe.js` (`API_VERSION`): the form starts on the account's own version, which can be years old.
6. **A secret key with custom permissions** (Stripe used to call it a restricted key): write for Customers, Checkout Sessions,
   Customer Portal, Subscriptions and Invoices, read for Prices. Nothing else, and nothing under "In connected accounts".
   Subscriptions covers the schedules that booked moves are kept on.

## In Cloudflare

The owner types the two secrets, from `bytes-website/crm-api-worker`. Never put them in a file, a command or a chat:

```
npx wrangler secret put STRIPE_SECRET_KEY --config wrangler.toml
npx wrangler secret put STRIPE_WEBHOOK_SECRET --config wrangler.toml
```

Then change `PAYMENTS` in `wrangler.toml` in a pull request. "Plan & billing" appears in the menu of each client who can buy:

- `"test"` with sandbox keys. Only the client IDs in `STRIPE_TEST_CLIENTS` can buy.
- `"on"` with live keys. Every client on the Free plan can buy.
- `"off"` stops new purchases. Subscribers can still manage and cancel, as long as the keys stay set. A payment page that
  is already open can still be paid until it closes, 35 minutes after it was made.

Emails about sales, failed payments, cancellations and problems go to the alert address of the BytesFX website in the
dashboard's Settings, or else to the first address in `ADMIN_EMAILS`. They use the website's email sender, so check that it
sends.

A key that doesn't match the setting sells nothing.

## Practise

With a test client, Stripe's test cards and a test clock, check each of these in the dashboard:

- buying, and the plan switching on
- the step before the payment page: once as a business and once privately. Both answers and the version of the text are in the
  metadata of the payment and of the subscription, and still there after the subscription is cancelled
- the box that accepts the terms: its own sentence, with a link that opens our terms, and no payment without it
- pressing Buy in two tabs: only one payment page works, and the other tab says so
- setting a plan in Manage Clients while the client has a payment page open: the page closes
- a renewal
- the payment page: it opens at all (it asks Stripe to close it after 35 minutes and to show dollars only), and the price is
  in dollars for a client abroad
- the emails to BytesFX: one for each sale, move, cancellation, failed payment and end, marked "[Practice]"
- a second subscription for other work on the same customer: the plan stays as it was
- what the page promises: a move up starts at once and shows the difference to pay before it is confirmed. A move down and
  a cancellation wait until the paid month ends, and can be taken back before then
- a move up and a move down, from the buttons on "Plan & billing" and from Stripe's own page
- a move up whose payment fails: which plan the client has afterwards, and what they are charged
- a move down that is booked: the page shows the plan and the date. If it only says that a change is booked, the log says why
- taking a booked move back
- "Manage billing" shows no "Update plan", and card, invoices, cancelling and renewing work there. With a move booked, it does show it
- buying in the trial: the payment page asks for the money that day
- signing out while on Stripe's page, then coming back
- a failed payment, then a paid one
- a failed payment that is never paid: the plan goes to Free, and "See past invoices" has nothing left to pay
- cancelling, and renewing before the month ends
- cancelling with a payment overdue, on "Plan & billing": the plan ends at once, the bill is void, and Stripe doesn't try the
  card again. Try it with a smaller plan booked too, and once with the bill of the renewal on which that plan starts
- the same with US$10 of other work on the overdue bill: the plan ends, the bill stays open, and BytesFX gets an email
- a cancellation with other work waiting for a bill: what is on the last bill, and that no refund email comes
- cancelling with only a move up unpaid: the plan stays until the month ends. Stripe refuses a move up whose card fails, unless
  it is told to allow an unpaid bill, so this is rare
- cancelling with a smaller plan booked, also with a payment overdue: the booking goes, and renewing brings back the current plan
- cancelling while other monthly work is on the same subscription: the page says first that its payment stops too, and BytesFX
  gets an email. Try it with the month paid and with a payment overdue
- cancelling with two plans at once: "See my plans" opens Stripe's page with both. Cancel each of them once, also with a payment
  overdue
- a refund with no cancellation, and what it does to the plan
- deleting the client, also with a payment overdue
- deleting a client whose customer was already deleted in Stripe. It works like any other delete
- buying again after the customer was deleted in Stripe. A new customer is made. (Tests only.)

Also confirm what the pretend Stripe could only assume: finding a price by its lookup key, listing a customer's payment
pages, the `bytesfx_client_id` metadata on a `checkout.session.completed` message, the shape of an error reply, and a message
that Stripe itself signed. The buttons for one move or a cancellation should open the page that confirms it. If Stripe's
front page opens instead, the portal's settings don't offer that move, and the log says so.

Check that the live key can read bills before anyone can buy: open one client's bills with it, or look for "could not be read" in the
log. Without that, an overdue client can only cancel for the end of the month.

Before the live keys are set, cancel each practice subscription in Stripe and check that the client's plan is Free, or delete
the test client. A practice subscription no longer counts once live keys are set, and the plan would stay on. It can't be set
by hand while the subscription runs.

## Change a price

Prices in Stripe can't be edited. Make a new price on the same product, move the lookup key to it, and set the same
`plan` metadata. Leave the metadata on the old price: existing subscribers stay on it, and it is how their plan is known.
Add the new price to the customer portal. Then change `plans.json`
([Change plans and prices](change-plans-and-prices.md)). Until both match, that plan can't be bought.

## Good to know

- Work that isn't a plan can be billed to the same customer in Stripe. Don't put `plan` in its price's metadata. Deleting
  the client cancels every subscription of that customer, including those.
- Put other monthly work on a subscription of its own, never on the plan's. On the plan's subscription its payment stops when the
  client cancels the plan. If that happens, the email says so: make a new subscription for the work that starts on that day.
- To take a plan away by hand, end its subscription. Don't take the plan off a subscription and leave other work on it: the client
  then keeps the plan here without paying, and can't cancel it.
- Refund in Stripe. Refunding and cancelling are separate choices there.
- Don't delete a customer in Stripe while their client exists: their subscription ends and they move to Free. They can
  buy again, as a new customer (checked in automated tests only).
- Change a paying client's plan in Stripe, on their subscription. Manage Clients refuses to.
