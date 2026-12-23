# Set up Stripe

How to switch on payment for Starter, Pro and Business. Do it all in a Stripe **sandbox** (the practice area) first, then
again in live mode. How it works is in the [knowledge base, section 6](../knowledge-base.md#6-plans-bot-modes-and-limits).

**Not yet tried against Stripe.** The tests use a pretend Stripe. Finish "Practise" below before any live key is set.

## In Stripe

1. **Prices.** Make one product each for Starter, Pro and Business. Give each a monthly price in US dollars that matches
   `bytes-website/public/plans.json`, and set on the **price**:

   | Plan | Lookup key | Metadata |
   |---|---|---|
   | Starter | `bytesfx_starter_monthly` | `plan` = `starter` |
   | Pro | `bytesfx_pro_monthly` | `plan` = `pro` |
   | Business | `bytesfx_business_monthly` | `plan` = `business` |

2. **Public details.** Set the address of the terms of service. The payment page asks clients to accept them, and Stripe
   refuses to open it without an address.
3. **Customer portal.** Let clients update their card, see invoices, switch between the three prices, and cancel **at the
   end of the billing period**. Charge the difference for a move up straight away. Schedule a move down for the end of
   the billing period.
4. **Failed payments.** Retry for two weeks, then **cancel the subscription**. Switch on Stripe's own emails for failed
   payments and expiring cards.
5. **Webhook endpoint.** `https://crm-api.bmorris0565.workers.dev/api/webhooks/stripe`, with these events:
   `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, and `customer.subscription.` followed by
   `created`, `updated`, `deleted`, `paused` and `resumed`.
6. **A restricted key** that can write Customers, Checkout Sessions, Customer portal and Subscriptions, and read Prices.
   Nothing else, unless reading a booked move needs one more (see "Practise").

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
- a move down that is booked: the page shows the plan and the date. If it only says that a change is booked, the key may
  not read subscription schedules: the log says so, and the key needs that permission
- taking a booked move back
- buying in the trial: the payment page asks for the money that day
- signing out while on Stripe's page, then coming back
- a failed payment, then a paid one
- a failed payment that is never paid
- cancelling, also with a payment overdue, and renewing before the month ends
- a refund with no cancellation, and what it does to the plan
- deleting the client
- deleting a client whose customer was already deleted in Stripe. If Stripe answers with an error, the delete refuses
  every time, and the code needs a change first

Also confirm what the pretend Stripe could only assume: finding a price by its lookup key, listing a customer's payment
pages, the `bytesfx_client_id` metadata on a `checkout.session.completed` message, the shape of an error reply, and a message
that Stripe itself signed. The buttons for one move or a cancellation should open the page that confirms it. If Stripe's
front page opens instead, the portal's settings don't offer that move, and the log says so.

Before going live, set each test client's plan by hand: a practice subscription no longer counts once live keys are set.

## Change a price

Prices in Stripe can't be edited. Make a new price on the same product, move the lookup key to it, and set the same
`plan` metadata. Leave the metadata on the old price: existing subscribers stay on it, and it is how their plan is known.
Add the new price to the customer portal. Then change `plans.json`
([Change plans and prices](change-plans-and-prices.md)). Until both match, that plan can't be bought.

## Good to know

- Work that isn't a plan can be billed to the same customer in Stripe. Don't put `plan` in its price's metadata. Deleting
  the client cancels every subscription of that customer, including those.
- Refund in Stripe. Refunding and cancelling are separate choices there.
- Don't delete a customer in Stripe while their client exists: they could not buy again.
- Change a paying client's plan in Stripe, on their subscription. Manage Clients refuses to.
