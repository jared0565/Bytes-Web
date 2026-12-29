# Change plans and prices

**Edit one file: `bytes-website/public/plans.json`.** Prices, limits, features and the chat caps all live there. Do not
copy a price into the website, the dashboard, crm-api or chatbot-api. They all read this file.

Before you change it, read the plan table and the rules in the
[knowledge base, section 6](../knowledge-base.md#6-plans-bot-modes-and-limits). The main points:

- **The recommended plan** is the one with `"featured": true` (Pro today). It gets the "Recommended" badge and the
  filled button in the Pricing section. Move the flag to change it.
- **No plan can have more than 50 websites.** Besides each plan's own limit, crm-api cuts every saved website list to 50
  in code (`.slice(0, 50)` in `crm-api-worker/src/index.js`). A plan limit above 50 has no effect until that code
  changes.
- **The Bytes bot quotes the prices.** chatbot-api builds the house bot's price list and trial wording from this file,
  so a price change reaches the chat on the website too.
- The per-minute chat limits are in `chatbot-api/wrangler.jsonc` (`CHAT_LIMITER`, `CLIENT_LIMITER`), not in
  `plans.json`.
- Paid plans say "unlimited" leads. Adding a cap means adding `leadsPerDay` or `contacts` to the plan. Enforcement
  already reads them. Leads over a cap are kept locked, and what clients are told about that (`lockedText` in
  `locked-leads.js`, `tellLocked` in crm-api) expects both caps and says "move to a paid plan": change those words too.

## Steps

1. Edit `bytes-website/public/plans.json`.
2. Run the crm-api plan and mode suites, then all of chatbot-api's tests. From the repo root:
   ```
   cd bytes-website/crm-api-worker
   node test/run.mjs plans modes
   ```
   ```
   cd chatbot-api
   node test/run.mjs
   ```
3. Build the website, then check the Pricing section and the dashboard's plan text in the preview. From the repo root:
   ```
   cd bytes-website
   npm run build
   npm run preview
   ```
   Mock the live API requests while you check (see [Run locally](run-locally.md)).
4. A new price changes the key information that buyers read before they pay. In `public/dashboard/buy-step.js`, set
   `INFO_VERSION` to today's date, and write the new words by hand in `crm-api-worker/test/key-info/<version>.json`. Leave the
   older files as they are: they are the record of what earlier buyers saw. The build fails until the two agree. The same goes
   for any other change to those words, for a new plan, and for a change to how clients cancel or get a refund.
5. Check the wording next to each number, in the Pricing section and in the dashboard.
6. Ask the owner before you merge. A price change is public the moment it deploys.

## Things that are not in the file

- **Premium models.** No plan may promise them, and the build fails if a plan card does. AI Plus only allows a premium
  model: an admin has to choose it for the bot, and a plan change does not.
- **Stripe's prices.** They are kept in Stripe as well, and a plan whose price there differs from `plans.json` can't be
  bought. Once payments are on, change both on the same day (see [Set up Stripe](set-up-stripe.md#change-a-price)).
  Existing subscribers stay on the price they signed up to.
- **Who changes a plan.** Stripe does for a client with a subscription, and Manage Clients refuses to. Admins change
  every other client's plan there.
