# BytesFX knowledge base

This is the reference for the whole project: what each part does, where it lives, how the pieces talk to each other,
and what is configured where. For step-by-step tasks, see [How-to guides](how-to/README.md). When something breaks,
see [Troubleshooting](troubleshooting.md). For the overview, see the [project README](../README.md).

**Last checked:** 17 Oct 2026, against `main` at `a1029f6`. Sections 4 to 7 and 9 were checked claim by claim against the
code. What only a real phone, a mailbox or the live site can show (keyboard behaviour, inbox tabs, link previews) comes
from `HANDOVER.md` and says so. `HANDOVER.md` is the owner's running log; this page is the reference. Change this page
in the same pull request as the code it describes. Where the two disagree, the code is right.

Contents:

1. [What the project is](#1-what-the-project-is)
2. [Repository map](#2-repository-map)
3. [Architecture](#3-architecture)
4. [Configuration and secrets](#4-configuration-and-secrets)
5. [Data](#5-data)
6. [Plans, bot modes and limits](#6-plans-bot-modes-and-limits)
7. [Features, by area](#7-features-by-area)
8. [External setup](#8-external-setup)
9. [Testing and checks](#9-testing-and-checks)
10. [Conventions](#10-conventions)
11. [Open items and known gaps](#11-open-items-and-known-gaps)

---

## 1. What the project is

BytesFX (Bytes Enterprises Ltd, London) is an agency website plus a small SaaS product. Three parts:

- **The website** is the agency homepage: services, process, a Pricing section, a contact form and a chat box.
- **The chatbot product** lets a business sign up, get a chat widget for its own website, and capture leads. Its
  owner manages it in the **dashboard**: leads, conversations, proposals, analytics and settings.
- **The sales follow-up engine** (the CRM). A verified lead is emailed questions. Replies come back by email. An AI
  drafts a proposal, and a person reviews it and sends it. Won and Lost outcomes are tracked, with analytics.

| URL | What it is |
|---|---|
| `https://web.bytesfx.com/` | The website (Vite build of `bytes-website/`) |
| `https://web.bytesfx.com/dashboard/` | The dashboard, for admins and clients |
| `https://web.bytesfx.com/onboarding/` | Self-serve signup and the 7-day trial |
| `https://web.bytesfx.com/plans.json` | The shared plan list (section 6) |
| `https://crm-api.bmorris0565.workers.dev` | The CRM API worker (`crm-api`) |
| `https://ai.bytesfx.com` | The chatbot API worker (`chatbot-api`) |

Admins are listed in the `ADMIN_EMAILS` variable in `bytes-website/crm-api-worker/wrangler.toml`. The list is checked on
every request: once a deploy takes an address off it, that admin's sessions stop working.

The Bytes website's own chatbot has the client ID `default`. Its prompt and settings are treated as the "house" bot.

---

## 2. Repository map

```
README.md                          Project overview, quick start and how to contribute
docs/                              This knowledge base, troubleshooting and the how-to guides
ARAMID.md                          The commit gate: what it checks and its commands
HANDOVER.md                        Owner's running handover log (kept up to date by hand)
CLAUDE.md                          Frontend rules: design guardrails and the screenshot workflow
wrangler.jsonc                     Website worker: serves bytes-website/dist as static assets
.github/workflows/deploy-worker.yml   CI: deploys chatbot-api, then crm-api, then the website, on every push to main
                                   (or on a manual start from main)

chatbot-api/                       Chat worker (TypeScript), at ai.bytesfx.com
  src/index.ts                     Chat endpoint, bot modes, scripted flow, website gate, LlmService (RPC)
  src/llm.ts                       Model catalogue (prices, premium flag) and provider calls
                                   (Anthropic, OpenAI, Gemini, OpenRouter)
  test/                            node test/run.mjs: 3 suites (chat, gate, scripted)
  schema.sql                       Early tables (leads, chat_logs, email_sequences); crm-api's migrations/ cover them too
  wrangler.jsonc                   D1, KV, the two rate limiters, and an hourly cron whose handler does nothing on purpose

bytes-website/                     The website and its static assets
  index.html                       Homepage markup (including the site's own chat box)
  src/main.js                      Homepage code: sections, Pricing, the site chat, the contact form (built by Vite)
  src/home.css, src/style.css      Homepage styles, both imported by main.js
  style.css                        Linked from index.html; holds the phone rules for the site chat (see section 7)
  og-src/                          Source for the link-preview images (not deployed)
  public/                          Copied as-is into dist (not bundled)
    plans.json                     THE plan list: prices, limits, features
    widget.js                      Chat widget that client websites load
    share.js, consent.js, track.js Share button, cookie banner, cookieless page-view beacon
    dashboard/                     Dashboard (vanilla JS, about 4,200 lines)
    onboarding/                    Signup flow
    privacy-policy.html and other legal pages
    _headers                       Security headers and the Content Security Policy
  crm-api-worker/                  CRM worker (Hono, plain JavaScript), at crm-api.bmorris0565.workers.dev
    src/index.js                   Auth, leads, sales flow, mail, analytics, admin, crons
    src/auth.js                    OAuth providers (Google, Facebook, LinkedIn)
    migrations/                    0001 to 0003; some tables and columns are created in code instead (section 5)
    data-fixes/                    One-off SQL for the live database, run by hand
    test/                          node test/run.mjs: 21 suites
    wrangler.toml                  Config for crm-api (use --config wrangler.toml with Wrangler)

research/                          Notes and analysis; not used by the build
```

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph browsers["Browsers"]
    site["web.bytesfx.com pages<br/>site chat, contact form, track.js"]
    widget["A client's website<br/>with widget.js"]
    dash["Dashboard and onboarding"]
  end
  assets["bytes-website worker<br/>static files from dist/"]
  chat["chatbot-api<br/>ai.bytesfx.com"]
  crm["crm-api<br/>crm-api.bmorris0565.workers.dev"]
  d1[("D1 chatbot-db")]
  kvs[("KV CLIENT_SETTINGS")]
  kvo[("KV OAUTH_TOKENS")]
  r2[("R2 bytes-lead-files")]
  ai["AI providers<br/>Gemini, OpenAI, Anthropic, OpenRouter"]
  mail["Email providers<br/>Resend, SendGrid, Mailgun"]
  routing["Cloudflare Email Routing<br/>reply@reply.bytesfx.com"]
  cron["Cron, every minute"]

  assets -. "serves pages and widget.js" .-> browsers
  site -- chat --> chat
  widget -- chat --> chat
  site -- "contact form, page views" --> crm
  dash --> crm
  dash -- "model list" --> chat
  chat -- "webhooks: new-lead, returning,<br/>domain-unlisted, ai-trouble (signed)" --> crm
  crm -- "service binding LLM" --> chat
  chat --> ai
  crm -. "Gemini, only if LLM fails" .-> ai
  chat --- d1
  chat --- kvs
  crm --- d1
  crm --- kvs
  crm --- kvo
  crm --- r2
  crm --> mail
  routing -- "lead's email reply" --> crm
  cron --> crm
```

The two workers share one D1 database and the `CLIENT_SETTINGS` KV namespace. crm-api reaches the AI models through
chatbot-api's `LlmService` (a service binding), so model calls go through one place. It calls Gemini itself only when
that binding is unavailable.

**Cloudflare resources** (account `107ddadecf5d982d0dc11c72affcce79`):

| Resource | Binding | Used by | Name or ID |
|---|---|---|---|
| D1 database | `DB` | both workers | `chatbot-db` (`83348fa4-873f-4b07-b372-6a6e3b0896b6`) |
| KV namespace | `CLIENT_SETTINGS` | both workers | `cffce7f12c7248f7935c31f7c591c726` |
| KV namespace | `OAUTH_TOKENS` | crm-api | `8ad06a763d6745d1bbbbd7fce1f4eb6c` |
| R2 bucket | `FILES` | crm-api | `bytes-lead-files` (lead attachments) |
| Service binding | `LLM` | crm-api | `chatbot-api`, entrypoint `LlmService` |
| Rate limiters | `CHAT_LIMITER`, `CLIENT_LIMITER` | chatbot-api | set in `chatbot-api/wrangler.jsonc` |

**Deploy order:** chatbot-api first, because crm-api binds to it. Then crm-api, then the website. Section 9 and the
[deploy guide](how-to/deploy.md) have the details.

---

## 4. Configuration and secrets

Secret values are never stored in the repo. Set them from inside the worker's own folder, with
`npx wrangler secret put NAME`. The names below are the ones the code reads.

**crm-api** (`bytes-website/crm-api-worker`). Add `--config wrangler.toml` to every Wrangler command in this folder.
Without it, Wrangler uses the website's `wrangler.jsonc` in the repo root and acts on the wrong worker.

| Secret | Purpose |
|---|---|
| `JWT_SECRET`, `OAUTH_STATE_SECRET` | Signs sessions and OAuth state |
| `ADMIN_SECRET` | Admin key login. TOTP 2FA is kept in KV under `totp:secret` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in |
| `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET` | Facebook sign-in |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | LinkedIn sign-in |
| `GEMINI_API_KEY` | Fallback used when the `LLM` binding is unavailable |
| `RESEND_API_KEY`, `WEBSITE_MAIL_FROM`, `WEBSITE_MAIL_NAME` | The Bytes website's email sender. A sender saved in Settings takes priority |

Variables in `wrangler.toml`: `ALLOWED_ORIGINS`, `AUTH_REDIRECT_URL`, `FRONTEND_*_URL`, `REPLY_DOMAIN`
(`reply.bytesfx.com`), `ADMIN_EMAILS`.

**`ALLOWED_ORIGINS` and a local page.** The list holds the origins allowed to call crm-api from a browser, and it
includes `http://localhost:5173` and `http://localhost:3000` so a dev server can reach it. The session cookie is
`SameSite=None`, so the browser sends it with any request from those ports — which would let any process on the
machine serve a page there and act as the signed-in owner. Since 27 Oct 2026 the cookie is therefore **ignored for a
local origin**: only the JWT in the `Authorization` header counts there, and a local page cannot read that (it lives
in the dashboard's own storage). The dashboard still works locally, because it sends both.

**Logs (since 1 Nov 2026): errors only.** `wrangler.toml` turns Workers Logs on with `invocation_logs = false`, so
Cloudflare keeps console errors and warnings and uncaught exceptions (3 days on the Free plan, 7 on Paid), but not the
per-request line. Cloudflare's docs say that line records request headers: they carry the `session` and `device_token`
cookies and the `Authorization` header, and most likely the visitor's IP address, which the privacy policy says is kept
for an hour at most. Whether Cloudflare masks any of them is not documented. A crash
logs `[CRM-API ERROR] <method> <path>` and the error (`app.onError`); the path never includes the query string, where
sign-in nonces, unsubscribe tokens and emails travel. `redact_query_string = true` also strips query strings from any URL
Cloudflare logs. Read the logs in the Cloudflare dashboard, on the crm-api Worker. To see every request
while debugging something specific, set `invocation_logs = true`, deploy, and set it back afterwards.

**chatbot-api is errors-only too (since 3 Nov 2026).** It had full logging on, and its per-request lines carried the
visitor's IP address (`cf-connecting-ip`, `x-real-ip`), kept 3 days on the Free plan and 7 on Paid. chatbot-api is the
worker behind the chat widget, so those were visitor IPs. Cloudflare cannot keep one request header and drop another,
so the per-request line is off and **the worker logs the country itself**: one `{ kind: 'chat', country, clientId }`
line per chat, on the chat's first message, with the country from `request.cf.country` (an ISO 3166-1 alpha 2 code,
`T1` for a visitor over Tor, absent when Cloudflare cannot tell). The chat text, the visitor's address and the request
headers never go into that line. The website worker runs no Worker code, so it produces no logs at all: measured on
3 Nov 2026, it had no invocation entries, while the same query on chatbot-api returned them.

**Measured 3 Nov 2026, one real log entry from each worker.** crm-api's entries carry the method, the URL and the path
and nothing else: no headers, no IP address. chatbot-api's did carry them — `cf-connecting-ip`, `x-real-ip`,
`cf-ipcountry`, `cf-ray` and `user-agent` were all present in a real entry — which is why chatbot-api is now
errors-only as well. A `console.log` entry carries no request context of its own (measured: the info-level entries had
none), so the country has to be logged by the worker itself.

**Workers Issues (since 2 Nov 2026)** is on for crm-api and chatbot-api (`[observability.issues]` in `wrangler.toml`,
`"issues"` in chatbot-api's `wrangler.jsonc`). It groups crashes, 5xx replies, failed runs and error logs into issues,
kept 7 days, and does not need the per-request line. The email alert is a built-in Cloudflare notification on Issues
(section 8). The `errors` suite fails if either worker loses Issues, or either worker loses its errors-only setting,
or the country line ever grows an IP address or a header. The
website worker serves files without running Worker code, so Issues does not watch it; only an outside uptime check
would notice the site going down.

**chatbot-api**:

| Secret | Purpose |
|---|---|
| `GEMINI_API_KEY` | Required. The default model and lead extraction use it. Without it, a chat that needs the AI returns 503 |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` | Optional providers. A model whose key is missing shows "(no API key)" |
| `ADMIN_API_KEY` | Keys the scrambled visitor ID used for the per-visitor chat limits (`visitorKey`). **It must stay set.** Without it every chat gets a 503, because an ID made with a fixed key could be matched back to an IP address. Changing it only resets that day's counts |

Each client saves its own email sender (Resend, SendGrid or Mailgun) in the dashboard. It is stored in KV under
`mail:<clientId>`.

**Development-only variables.** Leave both unset in production. The build fails if either is set in a worker's config
(`bytes-website/crm-api-worker/test/sec.mjs` reads both config files and checks).

| Variable | Worker | Effect |
|---|---|---|
| `ALLOW_LOCALHOST` | chatbot-api | `1` lets pages on `localhost` and `127.0.0.1` use any bot, as `web.bytesfx.com` can |
| `NODE_ENV` | crm-api | Nothing reads it any more. It used to turn on `/api/force-test-webhook`, a debug route that inserted a test lead; that route was removed on 27 Oct 2026. The dashboard's "Test lead" button does the same job |

Local development secrets go in `.dev.vars` or `.env` files in the worker's folder. Both are git-ignored, so they are
never committed. Neither worker has one today.

---

## 5. Data

**D1 tables** (database `chatbot-db`):

- `leads`, `chat_logs`, `email_sequences`, `crm_settings` (plan, trial dates, campaign mode, auto-approve, and where
  the client signed up from)
- `users`, `roles`, `automations`, `email_templates`
- `page_views`: cookieless visit records, with country, device, browser, source and campaign
- `lead_messages`: the email thread, plus scheduled tasks stored as `direction='task'`
- `lead_files`: lead attachments
- `settings_history`: every change to a client's settings (see "Settings change history" below)
- `signup_claims`: the gate a sign-up goes through (see "Sign-up claims" below)
- `website_trials`: which client has had which website (see "Sign-up claims" below)
- `billing`: who a client is to Stripe, and what their subscription gives (see "Payments" in section 6)
- `billing_notices`: emails to BytesFX about payments, waiting to be sent, and the keys of those sent (same section)
- `deletion_marks`: for 7 hours, that a lead or a chat was deleted (see "Deleting a lead, and finding a person" in section 7)
- `chat_alerts`: for 3 days, which chats of returning customers the business was emailed about (ids only)
- `ai_usage`: what AI cost, one row a day per client, purpose and model (see "AI cost" in section 7)
- `locked_leads`: for 90 days, leads over a plan's limits (see "Leads over the limit" in section 6). Made by crm-api's
  `ensureSales()`, like `locked_told`: when each client was last emailed about them

**Schema made by migrations.** `bytes-website/crm-api-worker/migrations/` holds three files:

- `0001_init.sql`: `leads`, `chat_logs`, `email_sequences`, `roles`, `automations`, `users`, `email_templates`,
  `crm_settings`
- `0002_plan_trial.sql`: `crm_settings` columns `plan`, `trial_started_at`, `trial_ends_at`
- `0003_page_views.sql`: `page_views`. Optional: crm-api's `ensurePageViews()` also creates it on first use.

`chatbot-api/schema.sql` holds an early copy of `leads`, `chat_logs` and `email_sequences`. chatbot-api's
`wrangler.jsonc` names a `migrations` folder that does not exist.

**Schema made by the code, on first use** (not in any migration):

- crm-api `ensureSales()`: the `lead_messages` and `lead_files` tables, and ten `leads` columns: `thread_token`,
  `brief`, `replied_at`, `last_reply_at`, `outcome`, `deal_value`, `lost_reason`, `closed_at`, `unsubscribed`,
  `proposal`
- crm-api `ensureSignupColumns()`: the `crm_settings` columns `signup_source` and `signup_campaign`, added on the first
  sign-up or the first load of Analytics → Visitors. There is no migration for them: SQLite has no
  `ADD COLUMN IF NOT EXISTS`, so one would fail on a database the worker has already changed.
- chatbot-api `ensureSchema()`: the `leads.session_id` column, and the `chat_logs` columns `session_id`, `flag` (the AI's
  label for the message) and `visitor` (the scrambled visitor ID), plus indexes. crm-api's
  `/api/logs` leaves `visitor` out of what it returns.
- chatbot-api `ensureSchema()` and crm-api `ensureChats()`: the `deletion_marks` table. `ensureChats()` also makes the
  `chat_alerts` table and makes sure of
  the columns above, except `chat_logs.received_at` (when a message arrived), which only chatbot-api uses.
- chatbot-api `costs.ts`: the `ai_usage` table, on the first paid AI call.
- crm-api `ensureHistory()`: the `settings_history` table and its indexes, on the first settings change or history read.
- crm-api `ensureBilling()`: the `billing` table and its index, on the first billing request, plan change or client
  deletion. `ensureNotices()`: the `billing_notices` table, on the first notice or the first run of the job that sends them
  with a Stripe key set (migration 0009 makes the same).
- crm-api `ensureClaims()`: the `signup_claims` and `website_trials` tables, on the first sign-up, saved website list,
  load of Manage Clients or release of a used email.

So the migrations alone do not give the live schema. A fresh database matches production only after both workers have
run.

**Time limits (since 27 December 2026).** Two jobs in crm-api run once a day, at 03:07 UTC. The `limits` suite tests them.

- **BytesFX's own chats** (`default`, `agency_demo`): a whole chat goes 12 months after its last message.
- **BytesFX's own leads:** a lead goes 24 months after the last contact, with its emails and files. Contact is the enquiry, a
  reply, an email either way or the chat, not a change in the dashboard. Won leads stay. The chat goes first, or is
  deleted by hand, so the lead keeps the date of its last message (`leads.last_chat_at`). A returning customer's new chat
  sets it too.
- **A deleted account:** 24 months after the deletion its user row, two-step row, websites, used-email mark, claims and the
  `deleted` line in `settings_history` go. That line dates the deletion, so it goes last, and the hourly history job leaves
  it alone. Releasing a used email flags its mark `released` instead of removing it, because the mark alone links the user row
  to the deleted client. A deletion that never finished, a client made again, and an address with another chatbot are not touched.
- **Clients' own leads and chats have no limit:** they are the client's to delete. Mailbox copies are deleted by hand.
- Analytics for the Bytes website therefore counts chats for the last 12 months at most.
- **Told to the public:** the Data Deletion page and section 5 of the privacy policy name these periods. `check-wording.mjs`
  checks the sentences, so change the jobs, both pages and that check together. Invoices have no period there yet.
  The account number from Google, Facebook or LinkedIn has no period: deleting a client clears it at once, with the name and photo.

**Sign-up claims (since December 2026).** `/api/register` used to check the mailbox and the client ID in KV and then
write, so two requests racing with one proof both passed. Now each is one row of `signup_claims`, whose key
(`kind`, `value`) is unique, and the database lets exactly one request insert it.

- **Rows:** `kind = 'email'` holds a keyed hash of the mailbox's one form (`canonicalEmail`, hashed with
  `JWT_SECRET`); the address cannot be read back. `kind = 'client'` holds the client ID. `client_id` is the sign-up
  that holds the row, `at` when, `done` whether that sign-up finished.
- **Unfinished claims:** a row starts `done = 0` and is set to 1 when the sign-up has written everything. One left at
  0 for 10 minutes (the worker was cut off) can be taken over by the next sign-up. A sign-up that fails takes back
  exactly what it made: its settings, its email link, its used-email mark and its unfinished rows.
- **Known limits, left as they are (owner's decision, 1 December 2026):** if that taking back also fails, the
  mailbox waits out the 10 minutes before it can sign up again. The hourly limits (sign-ups per network, emailed
  links per mailbox) are KV counters that are read and then written, so requests arriving at the same instant can
  each pass once more than the limit allows.
- **Kept after deletion:** deleting a client keeps both rows, for 24 months (see "Time limits" above). Releasing a used email in Manage Clients
  removes the mailbox's row and flags its KV mark `released`. No route removes a client ID's row: the ID is in install snippets that may still be
  on a website, so it is never handed out again. After the 24 months it is kept only as a keyed hash (`kind = 'spent'`).
  The first use copies in every client ID in `crm_settings` and
  `settings_history`.
- **If `JWT_SECRET` changes,** the mailbox rows and the `spent` client IDs no longer match. The KV mark `email_used:<address>` is still checked
  first, so a used mailbox stays refused.
- **The KV checks stay** (`email_client:`, `email_used:`), for accounts made before the table.
- **Websites are flagged, not refused.** `website_trials` gets a row (`domain`, `client_id`, `at`) for each website a
  client has, at sign-up and when the client saves its website list, and keeps it when the client is deleted. The
  domain is the one someone can own: `blog.shop.co.uk` and `shop.co.uk` are one, two `github.io` sites are two, and
  hosts shared by path (`SHARED_HOSTS`: a Facebook page) are left out. `GET /api/admin/clients` returns
  `earlierWebsites` for each client, and Manage Clients shows "Website seen before" on an account whose website an
  earlier account had. Nobody proves they own the website they type, so a refusal would let a stranger use up a
  business's trial; the admin decides. Websites of accounts made before this are recorded the next time they save
  their list.
- **The hourly sign-up limit** (5 from one network) is counted just before the claim, so a mistyped website does not
  use it up. A wider limit of 30 tries an hour sits at the top of the route.
- Tests: `test/claims.mjs`.

**A smaller public surface (since December 2026).** Two routes that needed no sign-in are gone.

- `GET /api/check-setup` told anyone whether an email had a chatbot. The onboarding page needed that only after a
  provider sign-in, so `/api/auth/exchange` now returns `hasSetup` with the name and email, to the browser that
  signed in. A page cached at `main.js?v=10` still calls the old route, gets a 404 and carries on with the sign-up.
- `POST /api/register-settings` changed a client's bot instructions with a setup token. No page called it. A setup
  token now only ends the sign-up (`/api/register-session`).
- The limit of three emails an hour to one address is counted per mailbox (`canonicalEmail`), so `name+1@gmail.com`
  and `n.ame@gmail.com` share one count.
- Tests: `test/proof.mjs`, `test/maillink.mjs`.

**How each sign-in provider is treated (since December 2026).** What matters is whether the provider says the
account's email is confirmed (`emailVerified` in `src/auth.js`).

| Provider | Email confirmed? | Dashboard sign-in by an owner | User record (`users`) |
|---|---|---|---|
| Google | Yes, unless Google says `verified_email: false` | A session at once | Made or reused |
| LinkedIn | Yes, unless LinkedIn says `email_verified: false` | A session at once | Made or reused |
| Facebook | Never: Facebook does not say | A sign-in link is emailed to the account's address | None |
| Google or LinkedIn, marked not confirmed | No | As Facebook | None |
| Emailed link | Yes: opening the link is the proof | A session when the button is pressed | Made or reused (`userForEmail`) |

- **A sign-in whose email is not confirmed** gets no session and reads or makes no user record. Before this, a
  Facebook sign-in for an address that already had a record ended in an error (`users.email` is unique).
- **A dashboard sign-in whose email is not confirmed** (every Facebook one, and a Google or LinkedIn one marked not
  confirmed) is always redirected to `/dashboard/?signin=link_sent&notice=<uuid>` and sees "Check your email" with
  the address. What differs goes to the mailbox: an owner is sent a sign-in link, a new address the sign-up link,
  and any other address (an admin's, one used before, the agency's own or the house address) the email
  `/api/auth/email-link` sends it: no chatbot uses this address, with no link and no free trial. The page reads the address once through
  `/api/auth/exchange` (the `notice` entry, 5 minutes, checked against the browser's nonce). The address is never
  in the page's address. The reply is the same when no email went (the mailbox limit, a mail fault).
- **"Email me a sign-in link" on the sign-in screen** answers in the same notice in the middle of the screen
  (`#link-sent`, set by `showLoginNotice` in `dashboard/main.js`), not in a small line under the form, which was
  easy to miss (the owner's request, 2 Dec 2026). Sent: "Check your email" with "We are emailing <address>. If
  this address has a chatbot, the email has your sign-in link ... If not, it says what to do next. ...". Refused
  by the server (the hourly limits) or no connection: "Email not sent" with the reason. An address that is not one
  stays as a line next to the field. A browser that cannot show a `<dialog>` still gets the old line. Tests:
  `scripts/test-dashboard-saves.mjs` ("Sign-in link: ...").
- **An address that no chatbot uses is emailed too** (`sendNoAccountEmail`, the owner's choice, 2 Dec 2026), so
  someone who typed the wrong address is not left waiting. Subject "Your BytesFX sign-in request": no chatbot uses
  this address; sign in with the address you signed up with; "Start for free" (the onboarding page), left out for
  an address used to sign up before, in any form, since it cannot start a second trial. It has no link that signs
  in or signs up. The page's reply is the same either way. The agency's own and the house addresses (an
  `email_client` entry of `agency_demo` or `default`) get it without the free trial: they cannot sign up or sign in.
  It counts towards the same limits (3 an hour per mailbox, 5 per network). A failed send is only logged
  ("[Email link] no-account email not sent"). Before this, such an address was sent nothing.
  Tests: `crm-api-worker/test/maillink.mjs` ("Who gets no sign-in link").
- **An admin address gets exactly the email a used address gets** (no chatbot uses this address, no free trial,
  no link), so nothing in it marks the address as an admin's (the owner's choice, 2 Dec 2026). From #150
  (`8e8ab13`, 2 Dec) until the next merge, admins were sent a note saying "This is an admin address"; the owner
  ruled that out, as it singles the address out. Every address that is not over the limit is now sent an email, and every reply
  waits for that send (before, only an address with a chatbot waited for one; reply times were not measured). The
  onboarding page's "email me a link" (`/api/signup/email-link`) sent an admin address nothing until 5 Dec 2026:
  its reply did not wait for a send, and stayed a 200 when the mail service was down, where every other address
  gets a 502. It is now sent the notice a used address gets there (`sendUsedAddressEmail`), word for word, and a
  mail fault gives it the same 502 (the owner's choice, 5 Dec 2026; reply times were not measured).
  Tests: `crm-api-worker/test/maillink.mjs` ("nor a sign-up link").
- **Such a sign-in is never told whether its address has a chatbot** (it could be someone else's address). The
  redirect above is the same either way, and `/api/auth/exchange` returns `hasSetup: true` only for an entry whose
  email the provider confirmed (`emailVerified` in the entry). On the sign-up page a Facebook owner is therefore
  not sent on to the dashboard; "Verify my email" sends them a sign-in link. The free-trial offer on the dashboard
  is shown only to a new account whose email is confirmed.
- **No provider sign-in is proof for a sign-up.** It only fills the name and email in; the emailed link is the proof.
- **Admins** need a provider-confirmed email and 2FA, so an admin cannot sign in with Facebook or by link.
- **Wrong 2FA codes pause code entry.** An admin account: 3 in a row, for 24 hours. A client, and the login with the admin
  access key: 5 in a row, for 15 minutes, then 1, 4 and 24 hours for each further pause without a success between. The
  person is emailed (not for the access key). A remembered device is not asked for a code, so a pause doesn't stop it. The
  counts are in D1 (`signin_fails`, `signin_paused_until` and `pause_level` in `user_2fa` and `admin_key_2fa`). To end a
  pause early, set `signin_fails` and `signin_paused_until` to 0 on that row in the database console.
- Tests: `test/maillink.mjs` (the three blocks at the end), `test/proof.mjs`, `test/offer.mjs`.

**Showing the AI model to a client (per client, off by default since 8 Dec 2026).** A client does not see which
model runs their chatbot, or what it costs, unless an admin switches that on for that client.

- **The switch:** Manage Clients, in the client's panel under the AI model and effort pickers: "Show the AI model to
  this client". Per client, off unless an admin switches it on. It is saved as `showModel: true` in the client's
  settings (`client:<id>` in `CLIENT_SETTINGS`). Only an admin's save can set it.
- **The old switch, `hideModel`, is not read.** From 30 Nov to 8 Dec 2026 the switch was on by default and saved as
  its opposite, `hideModel`; every Manage Clients save stored `hideModel: false` whether or not anyone chose it. So
  every client starts hidden under `showModel`. The next save of the client's chatbot settings, by an admin or the
  client, drops the stored `hideModel` (and records that in the settings history).
- **What the server sends a client while it is off:** `GET /api/config` leaves out `llmModel`, `llmEffort`,
  `draftModel` and `readModel`, and both it and `GET /api/chatbot/status` send `modelShown: false`; the status route
  leaves out `llmModel` too. Both also send `hideModel: true`, for a dashboard loaded before 8 Dec 2026: it hides
  the block only on that, and would otherwise show the platform's default model. Hiding the block on the page alone would leave the model readable in the browser's
  network panel. An admin is sent everything, with `modelShown: true` (`modelShownTo` in `crm-api-worker`).
- **What the client's page does while it is off:** the "AI Model" group stays hidden and empty, the model list
  (`GET /api/models`) is not loaded, and the status strip says "AI" without a model name. The email model pickers
  are taken out of the page for anyone but an admin, whether the switch is on or off. The chatbot keeps using the
  same model. The Bot Mode note does not point at "the AI model below": in AI mode it reads "Replies are written
  by an AI model", and the Scripted note drops its last sentence (`cbModeNote` in `dashboard/mode-notes.js`).
- **The model list needs a sign-in (since 8 Dec 2026).** It names the platform's default chat model, which is the
  model of every client with no model of their own, so it is no longer public. The chatbot worker hands it to
  crm-api through the `LLM` binding (`LlmService.catalog`), and the dashboard reads it from `GET /api/models`
  with the sign-in. An admin gets all of it. A client gets only the model that answers its bot (its own, or the
  default chat model when it has none), and only while the switch is on; otherwise 403. The old address,
  `ai.bytesfx.com/public/models`, answers 404 and names no model.
- **Not covered:** `dashboard/main.js` names the built-in default models in its source (`PM_BUILT_IN`,
  `SALES_DEFAULT_LABEL`). The client's page does not show them.
- Tests: `test/modes.mjs`, `scripts/test-dashboard-saves.mjs`, chatbot-api `test/modellist.mjs`.

**Settings change history (since 2 Nov 2026).** crm-api records every change to a client's settings in
`settings_history`, one row per changed setting:

- **What:** the chatbot settings (`client:<id>`, the Bytes website's own bot included), the email sender (`mail:<id>`)
  and the plan and campaign settings (`crm_settings`: campaign mode, auto-approve, plan, trial dates). Each row holds
  when, the client, which settings (`store`), the setting (`field`; one inside a group reads `socials.linkedin`), and
  the old and new value as JSON. Bot instructions are kept in full.
- **Secrets are never kept.** A setting whose name holds key, secret, pass or token (the email sender's API key and SMTP
  password) is recorded with `masked = 1` and no values: only that it changed.
- **Who:** `owner` or `admin` with the email of their account at the time; `admin (access key)` for the key login
  (no account); `sign-up (unconfirmed email)` with the email typed at sign-up; `automatic` for jobs (`trial expiry`,
  `hourly plan check`, `mode rename`). When a person's change causes others (an admin's plan change cuts the website
  list), those are recorded under that person. `source` says what made the change: the route (`POST /api/config`) or
  the job.
- **How:** every write goes through `saveClientConfig`, `saveMailSettings`, `savePlanRow` and `deleteClientSettings`,
  between the `Settings writes: start` and `end` markers in `src/index.js`. The `history` suite fails if anything else
  in crm-api (or chatbot-api) writes these settings. Where a sign-up came from (`signup_source`) is Analytics, not a
  setting, and is not recorded.
- **A failed recording never fails the save.** It is logged as `[History] Not recorded`, which reaches Workers Issues
  and the email alert.
- **Kept 2 years.** The hourly job (minute 7) removes older rows, except the one that says a client was deleted (see
  "Time limits"). Deleting a client deletes its history and keeps one
  row: the client ID, when, which admin, and `deleted`. If its history cannot be deleted, the delete does not finish, so
  the admin tries again. Until the delete is finished, that row's old value is `unfinished`. The privacy policy (section 5) says this.
- **Reading it:** `GET /api/admin/clients/<id>/history` (admins only), newest first. `limit` is 1 to 500 (100 by
  default); `before=<id>` gives the next page. There is no dashboard view yet.
- **Not recorded:** changes made outside the app (the Cloudflare dashboard, `wrangler`, the database console,
  `data-fixes/`), and two-step sign-in or sign-in method changes. History starts on 2 Nov 2026. KV can return a value up
  to about a minute old, so two saves seconds apart can show a slightly stale old value.

**KV keys:**

| Key | Namespace | Holds |
|---|---|---|
| `client:<id>` | `CLIENT_SETTINGS` | The bot's configuration: company name, mode, system prompt, model, effort, services, allowed domains, branding, widget settings, questions, booking link, alert email (set to the sign-up email at sign-up; when empty, alerts go to the first admin for the Bytes website, else to the sender address), drafting and reading models, Proof and offers (`proof`, `howWeWork`, `commitments`, `freeStep`, `actNow`) |
| `mail:<id>` | `OAUTH_TOKENS` | A client's email sender |
| `email_client:<email>` | `OAUTH_TOKENS` | Maps an owner's email to a client ID |
| `migr:bot-modes-v1` | `OAUTH_TOKENS` | One-time mode-migration flag |
| `unlisted:<id>:<domain>` | `OAUTH_TOKENS` | Set once the "used on a website that is not on your list" alert has been sent |
| `unlisted:<id>:sent` | `OAUTH_TOKENS` | Set for 7 days after an alert, so the owner gets at most one a week |

Other `OAUTH_TOKENS` keys hold session and login state: `device:*`, `totp:*`, `setup:*`, `exchange:*`, `pending_2fa:*`,
and `signin_tag:*` (a sign-up's ad tag during a social sign-in, 10 minutes).

---

## 6. Plans, bot modes and limits

**`bytes-website/public/plans.json` is the single source of truth.** Change prices and limits there and nowhere else.
Three places read it:

- crm-api, bundled into the worker
- chatbot-api, bundled, for the chat limits, the daily cap of each bot mode, and the prices and trial the Bytes bot
  quotes
- the website's Pricing section (imported by Vite), and the dashboard and onboarding (`fetch('/plans.json')`)

| Plan | Price | Bot mode | Websites | Leads | AI follow-ups | Hide badge | White label |
|---|---|---|---|---|---|---|---|
| Free | $0 | Scripted | 1 | 10/day, 50 total | – | – | – |
| Starter | $29/mo | AI | 3 | unlimited | ✓ | – | – |
| Pro | $79/mo | AI | 10 | unlimited | ✓ | ✓ | – |
| Business | $149/mo | AI Plus | 25 | unlimited | ✓ | ✓ | ✓ |
| Enterprise | custom | AI Plus | 50 | unlimited | ✓ | ✓ | ✓ |

No plan allows more than 50 websites. A saved list is cut to 50 on every plan: on `POST /api/installations`, on the
admin's `POST /api/config` and on `/api/site-settings`.

`"featured": true` (on Pro today) marks the recommended plan. The Pricing section gives it the "Recommended" badge and
the filled button. Move the flag to change the recommended plan.

**Bot modes:**

| Mode | Messages per day | Notes |
|---|---|---|
| `scripted` | 400 | Guided questions built from the client's Services list |
| `ai` | 2,000 | |
| `ai_plus` | 5,000 | Allows premium models (output price above $15 per 1M tokens) |

Older mode names map across: `free` and `standard` become `scripted`; `pro` becomes `ai`; `elite` becomes `ai_plus`.

**Payments (Stripe).** Built, and being practised: `PAYMENTS` in crm-api's `wrangler.toml` is `test`, with practice keys, so
only the test clients named there can buy. To go live, follow [Set up Stripe](how-to/set-up-stripe.md).

| Route | What it does |
|---|---|
| `GET /api/billing` | How the client's plan is paid for, what they can do, and what each smaller plan would take away. `?check=1` asks Stripe first. With a payment overdue, `cancel` says what cancelling does |
| `POST /api/billing/checkout` | `{ plan, buyer, country, info }`: the address of a Stripe page to pay on |
| `POST /api/billing/portal` | The address of Stripe's page for card, plan, invoices and cancelling. With `{ plan }`, the page that confirms that move (`free` = cancel) |
| `POST /api/billing/cancel` | Only with a payment overdue: ends the plan now and gives up the unpaid bill |
| `POST /api/webhooks/stripe` | Signed messages from Stripe |

- **The page.** Clients see "Plan & billing" in the dashboard's menu (`billing-page.js`) once `show` in `GET /api/billing` is
  true: when they can buy, or have been to pay before. Until then their upgrade buttons open the website's prices.
  Admins never see it. The server decides what is offered, and the page only words it.
- **The step before Stripe's page** (`public/dashboard/buy-step.js`, read by the page and by crm-api). "Upgrade" asks who the plan is
  for, a business or the client privately, and in which country. Then it shows the key information that fits the answers, and
  "Go to payment". Nothing is chosen beforehand. A new answer to the first question asks for the country again.
  - Private buyers in the EU, Norway, Iceland and Liechtenstein, and anybody in the countries of `NOT_SOLD`, read why they can't
    buy. The server checks the same lists before it asks Stripe anything: 409 for an older page, 400 without both answers, 403
    for a country we don't sell to. It goes by the buyer's own word.
  - `buyer`, `country`, `key_info` (`INFO_VERSION`) and `key_info_at` are kept in the metadata of the payment page and of the
    subscription in Stripe, not in our tables. The email about a new subscription says who bought it.
  - The exact words of each version are in `crm-api-worker/test/key-info/<version>.json`, written by hand. New words or a new price
    need a new version with a file of its own. Never change the file of a version that has been live: it is the record of what
    those buyers saw.
  - The 14-day refund is asked for by email. "Cancel my plan" doesn't give one: it keeps the plan until the month ends. BytesFX
    refunds by hand in Stripe.
  - On Stripe's page, the box that accepts the terms also says that they pay every month until they cancel (`agreeText`).
- Back from paying, the page asks for about a minute until the server says that the plan is on. It never says so itself.
- What a smaller plan takes away (`lostOnSmaller`) is worked out by trying the move on a copy of the client's settings.
  The page shows it before it opens Stripe, whose own pages can't.
- A move booked for the end of the month is on a schedule in Stripe. It is kept in `billing.next_plan` and `next_at` for the
  page only. If it can't be read, the plan still follows the subscription, and an error is logged.
- If Stripe won't open the page for one move, the client gets its front page, where they can do the same by hand.
- **"Manage billing"** opens Stripe's front page without "Switch plan" (`ourPortalPage`), because Stripe can't show what a smaller plan
  takes away. Stripe lets each opening use its own settings, so crm-api makes a second set: a copy of the Dashboard's settings for the
  customer portal, without that option. It is made when first needed, and again by the daily check when the Dashboard's have changed.
  - The buttons for one move use the Dashboard's settings, since Stripe only opens them for a plan in those. So "Switch plan" stays on
    there. So does "Manage billing" while a move is booked: taking it back needs that option.
  - If the second set can't be made or used, the page opens with the Dashboard's settings, the log says so, and it is tried again after
    an hour. If Stripe refuses it in the daily check, BytesFX gets an email.
- Stripe can cancel a subscription that has other work on it, but can't change its plan. So such a client sees "Contact us" in
  place of the buttons for a larger or smaller plan. Change the plan in Stripe for them, and the site follows it.
- A message only says whose subscription to look up. `syncBilling` asks Stripe for the current state and moves the plan
  to it, so repeated, late and out-of-order messages do no harm. A daily check at 03:07 UTC looks everyone up again:
  subscribers first, then clients who only opened a payment page, and of each the one not looked at for longest
  (`billing.checked_at`).
- A customer can have subscriptions for other work. One counts as a plan when its price names a plan in `plans.json`, when
  our payment page made it (`bytesfx_client_id` in its metadata), or when it is the one on record.
- **Emails to BytesFX** (`tellNews`, `keepNotices`, `sendBillingNotices`): a new subscription, a change of plan, a
  cancellation or its undoing, a failed payment, a late one that is paid, a plan that is switched off or ends, and anything
  that needs a look in Stripe. They are written to `billing_notices` and sent by the every-minute job, so mail that is slow
  or down never holds up a plan. `billing.told` is what BytesFX was last told: each change is told once, and one that was
  missed is told at the next look. A problem that goes on is told once a week. With no working email sender they wait. They
  go to the website's alert address (Settings), or else to the first of `ADMIN_EMAILS`, never to the client.
- A client has one payment page at a time. Buying closes their earlier pages, asks Stripe whether they already
  subscribe, and gives out the new page only if no other was given out meanwhile and their plan is still Free. A page
  closes by itself after 35 minutes (Stripe takes no less than 30), and shows dollars only.
- `billing.plan` is the plan Stripe pays for. When it is null, the client's plan is set by hand and payment never
  touches it.
- When an admin sets a plan, the client's payment pages are closed and Stripe is asked where they stand first. A client
  with a subscription is refused. If Stripe can't be reached, the plan is not changed. Adding or ending trial days never
  touches the plan. A paid plan that is saved as it is, and trial days on one, keep the chatbot mode an admin chose. The
  mode is only fitted again if an earlier change of plan didn't reach the settings.
- A failed payment keeps the plan while Stripe retries. The plan goes to Free only when the subscription is seen to have
  ended, or is unpaid or paused. A fault or an odd answer changes nothing and logs an error.
- **Cancelling with a payment overdue** happens on our own page, and ends the plan at once (`cancelOverdue`). Only the
  client's own press does that. A cancellation made in Stripe keeps its date. The subscription is ended first and its bill voided
  after, so a fault in between can't lead to another charge. `cancelState` decides which way it goes: `now`, or `later` if the
  running month is paid and something else is overdue, such as an upgrade (Stripe's page, at the end of the month). If
  the bills can't be read it is empty, and Stripe's page is used. BytesFX gets an email if the key is what was refused.
- **Every client with a running plan can cancel on "Plan & billing".** A smaller plan that is booked is no obstacle: Stripe drops
  the booking. The rest depends on `billing.beside`, which every sync works out (`besideOf`):
  - `work`: other monthly work is on the same subscription. It stops with the plan. The page says so before the button, and
    BytesFX is emailed to move the work to a subscription of its own.
  - `plans`: another plan of theirs goes on. They choose on Stripe's front page, and the site never guesses. Once the plan that
    the page shows has an end date and its month is unpaid, our own button ends it at once. If they cancel the other one there
    while its month is unpaid, BytesFX gets an email to end it that day. After a colon: which of the two has other work on it.
  - `ending`: a payment for this plan is overdue, and another plan is cancelled already but still runs. They keep that one until it
    ends, and the page says so.
  - `gone`: BytesFX took the plan off the subscription by hand, and only other work is left. Nothing can be cancelled here, whatever
    else they have, and BytesFX is told each week what to do. `billing.item_id` is the plan's own item, which is how this is known. It also keeps a
    plan whose new price lacks the `plan` metadata from being taken for other work.
- A press to cancel carries what the page said (`beside`, and `mark` for which plan). Both routes ask Stripe again and refuse with
  409 if it isn't so any more. The answer says how things stand, and the page shows that.
- With two plans, the one that ends may not be the one that is shown. So each sync settles the unpaid bills of every plan that
  ended in the last two days. The daily check settles the older ones.
- A subscription that names no plan stops counting once their plan is on a newer one. It would otherwise give them a plan nobody
  pays for when the newer one ends. BytesFX is told once to look at it, in case it is for a plan after all.
- **A bill with other work on it** is never voided by the code. Stripe puts work billed to the same customer on their next plan
  bill. When the plan ends, such an unpaid bill stays open and BytesFX gets an email each week until it is settled in Stripe. If the client is deleted
  here, there is one last email.
- **A bill paid as its plan ended, or later,** gives BytesFX one email to look at a refund (`paidTooLate`). When a plan is
  ended at once, work that was waiting for a bill goes on the next bill of another subscription of theirs, or on none. When a
  cancelled plan runs out, Stripe puts it on a last bill. So the email about the end says to look before billing it.
- When a subscription has ended, the bills it left unpaid are voided in Stripe (`voidUnpaid`). So BytesFX gives up the last
  bill. The client would otherwise still be asked to pay for a plan that is over. Bills made by hand stay. If it fails, the
  plan still goes to Free, BytesFX gets an email, and the daily check tries again. The key needs "Write" for Invoices.
- The chatbot's settings follow the plan only when it changes, so a renewal keeps a mode an admin chose. `fittedTo` in
  the saved settings is the plan they were last fitted to. If it isn't the plan Stripe pays for, they are fitted again.
- An admin's plan or trial change works the same way without Stripe: it writes a new `plan_mark` in `crm_settings`, and
  settings saved with an older `planMark` are fitted again. A client with no mark is left as they are.
- Deleting a client closes their payment pages, cancels their subscription and voids their unpaid plan bills first. If that
  fails, nothing is deleted. Bills made by hand, and bills for other work, stay. If the customer was deleted in Stripe and
  Stripe refuses to void a bill, the delete goes on and BytesFX gets a notice.
  A payment that still arrives for a deleted client is cancelled, logged as an error and emailed to BytesFX. Refund it in
  Stripe. A delete cancels every subscription of that customer in Stripe, also one for other work.
- If a customer is deleted in Stripe, their subscription ends there and the client moves to Free. When they next buy or open
  Stripe's page, the old customer is taken off their record, and buying makes a new one.
- A message that arrives during a delete is answered 503, so Stripe sends it again. While a client is being deleted, their
  plan can't be changed.
- A delete writes the "deleted" line of the settings history first. A save still under way then removes what it wrote.
  Once a client has been to a real payment page, deleting them needs the live key, so keep the keys set even if payments
  are switched off.
- Practice keys work only for the client IDs in `STRIPE_TEST_CLIENTS`, because anyone can pay with Stripe's test card.

**Leads over the limit** (since 27 Dec 2026) are kept, locked, where they used to be deleted. `POST /api/webhooks/new-lead`
moves such a lead from `leads` to `locked_leads` (`lockLead`), so no list, count, export or email that reads `leads` can
show or use it. New code that should know of locked leads has to read that table itself.

- **One for each chat.** chatbot-api finds no lead for the chat afterwards and saves one again on later messages. That one
  updates the locked copy, and never replaces what is known with less. A new one follows the same rules as in `leads`: not
  the same address twice in 30 days, at most 3 an hour from one visitor. If the chat goes on after midnight and fits the
  new day, it becomes a normal lead and the locked copy goes. In an AI chat (a trial) no AI reads a locked lead's chat, so
  it holds the visitor's own words.
- **They open** (`openLocked`) when the plan has no lead limits: when the client loads their leads, and every hour. They keep
  the time they came in and get no automatic email, as the visitor may have written weeks ago. Their address was never
  confirmed, and campaigns need that, so the lead's details offer "Send confirmation email"
  (`POST /api/leads/:id/confirm-email`). If the same address has made a normal lead within 30 days by then, no second lead is
  made: what the locked one says is added to its summary ("Earlier enquiry (date): ...").
- **The client is told** by a note on the Leads page (`GET /api/leads/locked`, `locked-leads.js`), and by an email from the
  website's own sender to their sign-in address, at most once in 7 days (`tellLocked`), with nothing about the visitor in it.
- **The chat is not locked:** Chat Logs show it as they show every chat, with what the visitor typed.
- **They are deleted** after 90 days (`LOCKED_KEPT_DAYS`), with the client, or one by one in Find a person. That shows a
  client the address and the date only; an admin sees all of it. The chat is not deleted after 90 days.

**Chat limits** are the same on every plan. The first four are in `plans.json` under `chat`, and `chatLimits`
(`public/dashboard/billing-page.js`) says them on the pricing section and on Plan & billing:

| Limit | Value | Notes |
|---|---|---|
| Messages per chat | 10 | Later messages get a fixed reply with no AI call. A first email typed after that is still saved as a lead, and what is written after an email is added to the lead |
| Characters per message | 500 | Both chat boxes stop typing there and show a count. The server refuses longer messages |
| Messages per visitor per day, per bot | 30 | The visitor is a keyed hash of their network that changes daily (`chat_logs.visitor`) |
| New leads per visitor per hour, per bot | 3 | Each new lead sends a confirmation email. A lead over the limit is not saved |
| Messages per visitor per minute, per bot | 8 | `CHAT_LIMITER` in `chatbot-api/wrangler.jsonc`, not `plans.json` |
| Messages per bot per minute, all visitors | 300 | `CLIENT_LIMITER` in `chatbot-api/wrangler.jsonc` |
| Messages per bot per day | 400, 2,000 or 5,000 | Set by the bot mode (table above) |

The server checks them in this order: the two per-minute limits, the message length, the daily limits, then whether the
chat is still open. A visitor's network is their IPv4 address, or the first half (/64) of an IPv6 address (`netOf`).
All three per-visitor limits count the network, so changing address inside one IPv6 network does not reset them.

Fixed replies (over a limit, chat closed, AI unavailable) are not written to `chat_logs`, so they do not use up the
daily allowance. The one exception is a first email typed after the 10-message limit: that message is logged and the
lead is saved. A visitor who gave an email and writes on in a chat that is over is told that the team has their details,
so their words are added to that chat's lead ("After the chat ended they wrote: ..."), while there is room in its summary
(6,000 characters), and an update of the lead that is still on its way keeps them. They are not logged: one more row would push the chat's first message out of what the bot reads. No AI reads
them, so a budget written then is in the summary only. Nothing is added from a chat closed as spam, or when the chat has
no lead of its own (a returning customer, or a lead over the limit).

**Chat IDs.** The server creates each chat's ID, and the browser keeps it in the tab. An ID the browser sends is reused
only when this chatbot has saved messages under it in the last 6 hours. Any other ID (made up, belonging to another
chatbot, or idle too long) is replaced with a new one. Whoever holds a live ID can continue that chat. The ID is not
tied to the visitor's network, on purpose, so a phone that changes network keeps its chat.

**Plan rules** (crm-api `entitlements()`, `modesForPlan()`, `syncBotMode()`):

- **Trial:** 7 days, and it only matters on the Free plan. A trial gives AI replies and AI follow-ups on Free limits
  (1 website, badge on). A paid plan always gets its own entitlements, even during a trial.
- **Admin-only settings:** bot mode, AI model, effort and the sales email models are set by admins only, in Manage
  Clients. Clients see them read-only, and their saves never change them.
- **Plan changes:** the bot moves to the new plan's top mode. A downgrade forces the badge on, strips white-label
  fields and cuts the saved website list to what the new plan allows (the first websites are kept). The list is also
  cut when an admin saves a client's websites, and an hourly pass cuts any list left over from an earlier downgrade.
- **Plan changes are manual** while payments are off (see "Payments" above). Admins change plans in Manage Clients. "Choose
  <plan>" on the Pricing section pre-fills the contact form.

---

## 7. Features, by area

Each entry says where the code is. Start there before changing anything.

### Website (`bytes-website/src/main.js`)

- **Homepage sections and the site's chat box.** Markup is in `index.html`. `public/widget.js` is a separate embeddable
  widget for client websites. A change to one usually belongs in both.
- **The AI chatbot page** (`/ai-chatbot/`, source `bytes-website/ai-chatbot/index.html`) sells the chatbot on its own.
  It keeps the homepage's colours, type and buttons but has its own composition (styles in `src/chatbot.css`), so it
  doesn't read as the homepage: the opening holds the chat itself, then what it does (pieces of the real screens with
  example data), three steps with the install line, the plans, questions and a closing call to action. Section heads
  are left-aligned with no label above them.
  - The chat in the opening is the Bytes bot built into the page, with no floating button. `src/chatbot-page.js`
    passes `initChatbot` its own `sessionKey` (a chat begun on the homepage doesn't carry on there, and the
    reverse) and its own quick questions about the chatbot, ending in a "Start my free trial" link to
    `/onboarding/`. The bot isn't told which page a message came from, so each question stands on its own.
    The questions go after the first message, so the same link is also in the page's HTML above the text box
    (`#chatGo`, hidden), and `chat.js` shows it then, or at once for a conversation carried on in the same tab.
    The homepage has no `#chatGo`, so its chat is unchanged.
  - Plain HTML, so search engines and AI tools read it without running a script. `vite.config.js` writes the plan
    cards (`src/plans-html.js`), the questions and the structured data (`src/chatbot-content.js`) and the `{{...}}`
    values (trial days, currency, the lowest paid price) into it from `plans.json` on every build.
    `scripts/check-chatbot-page.mjs` runs after `vite build` and fails the build when a plan, price or question
    differs, a placeholder is left, sitemap/robots are missing, the opening loses the chat or its facts drift from
    `plans.json`, the chat loses its kept "Start my free trial" link, a label comes back above a heading, the
    install line differs from the dashboard's (`config-embed` in `public/dashboard/main.js`), the homepage's chatbot
    heading repeats the page's, or the faint text colour (`--text-faint` in `home.css`, shared with the homepage)
    drops under 4.5:1 on any surface.
  - A paid plan's button goes to the homepage contact form as `/?plan=<id>#contact` (with `&client=<id>` when the
    visitor came from the dashboard), until checkout is online. Free says "Start free" and notes the AI trial it
    includes; it goes to `/onboarding/`.
  - Old links to the homepage pricing (`?upgrade=<plan>` or `#pricing`, including badge links saved on clients' bots)
    are sent to `/ai-chatbot/` by `src/main.js`, keeping the plan, client and referral details. New badge links,
    the dashboard's upgrade buttons, onboarding and the Bytes bot's pricing link point at the page directly.
  - The "Powered by BytesFX" badge (`public/widget.js`) puts a client's referral ID in the query as `ref=`, ahead of
    `#pricing`, so the page still scrolls to the plans and the visit statistics count the ID as the source
    (`track.js` reads `ref` when a link has no `utm_source`). A bot with no saved badge link opens the page's plans.
  - The homepage keeps a short chatbot section (`renderChatbotTeaser`) and its menu says "AI Chatbot" instead of
    "Pricing". The site chat is `src/chat.js` and the shared page behaviour `src/ui.js`, loaded by both pages.
  - `public/sitemap.xml` lists the public pages (add a new page there); `public/robots.txt` names it and keeps
    crawlers out of `/dashboard/`.
- **Contact form** posts to `POST /api/public/website-lead`.
- **The services the site sells.** Four: websites, website upgrading, custom applications and AI chatbots. They are named
  in the homepage's services bento (`src/main.js`), in the contact form's service list, in the footer's Services list (the
  homepage and the four legal pages), in the CRM's service labels (`WEBSITE_SERVICES`, crm-api) and in the house bot's
  prompt and button list (`HOUSE_SERVICES`, chatbot-api). A change to one service is a change in all of them.
  The chat's buttons use the contact form's names and order (Website development, Website Upgrading, Application
  development, Chatbot solutions, then "Other / not sure"), so a lead records the same service from either; a check in
  the chatbot-api tests compares the two.
- **No claim without evidence.** The homepage proof row and the legal pages' strip say only what is true today: a
  reply within 24 hours, a chatbot that captures leads 24/7, and free to start with no card. The old 150+ projects,
  98% satisfaction and 50% ROI figures were removed in November 2026 because no records backed them, and so were
  the offline chat replies' delivery times and portfolio claims. Add a figure only when records back it.

**Cookie banner** (`public/consent.js`, loaded first in `<head>` by the homepage, the four legal pages and onboarding):

- Since 17 Oct 2026 it does not open on a first visit (`ASK = false`). No tag on the site sets analytics or marketing
  cookies: the CSP in `_headers` runs only the site's own scripts, and the visit statistics are cookieless.
- The footer's Cookie Settings link opens it.
- It is Google Consent Mode v2. Before any tag runs it sets defaults: analytics and ads denied in the EEA, the UK and
  Switzerland; elsewhere analytics granted, and ads granted unless the browser sends Global Privacy Control. With no
  tag on the site, these defaults change nothing today.
- The choice is kept in `localStorage`. A copy is also written to a cookie, and that cookie is only read when browser
  storage is blocked — it is a fallback, not the record. So a cookie planted by another site (a sibling
  `bytesfx.com` host, for example) grants nothing on its own. On https the cookie carries the `__Host-` prefix, so
  only this exact host can set it.
- For code: `window.BytesConsent.get()` returns the stored choice or `null`; `.open()` opens the settings; `.reset()`
  clears the choice and asks again.
  Every choice fires a `bytes:consent` window event and a `consent_update` `dataLayer` event.
- Before adding Google Analytics, Google Ads or a pixel, set `ASK = true`, bump `VERSION` so everyone is asked again,
  and update the cookie policy, the privacy policy (section 8) and the data-deletion page. Those pages currently say
  the site sets no analytics or marketing cookies and shows no banner.
- **The build checks this.** `bytes-website/scripts/check-consent.mjs` fails the build when the CSP allows a
  third-party script, or a page loads one from another host, while `ASK` is false. `bytes-website/scripts/test-consent.mjs`
  checks the cookie rules. Both run in `npm run build`, and so in the deploy workflow.
- How-to: [Add a tracking tag](how-to/add-a-tracking-tag.md).

**Link previews and the Share button** (`public/share.js`):

- The homepage, the legal pages and onboarding each have their own `og:` and `twitter:` tags.
- Images: `public/og-home-2.jpg` (homepage and legal pages, since 27 Oct 2026) and `public/og-trial.jpg` (onboarding).
  Both are 1200×630 JPEGs of about 80 KB, made from `bytes-website/og-src/`. They are not deployed from there.
  Instructions for remaking them are at the top of `og-src/home.html`.
- X shows only the image, with no title or description, so the offer has to be in the picture. LinkedIn and Facebook
  share links take only the address, so their text comes from `og:title` and `og:description`.
- A changed image needs a new filename, because platforms cache previews by address. `og-image.png` is kept for posts
  that already show it, and so is the older `public/og-home.jpg`, which the new image replaced.
- The legal pages' Share button shares the homepage, through `data-share-path="/"` on `<html>`.
- Shared and copied links carry `utm_source=<target>`. crm-api's `UTM_NAMES` gives each a name in Analytics.
  `track.js` removes the `utm_*` tags from the address bar once the visit is counted.
- Only the platforms' own tools show what each platform really displays: Facebook's Sharing Debugger and LinkedIn's
  Post Inspector, run against the live site.
- How-to: [Remake the share images](how-to/remake-share-images.md).

**Site chat on phones.** Both chat boxes fill the screen: the widget at 480px wide and under, the site chat at 768px
and under. Neither shows its launcher while open. The × closes the chat.
On wider screens the site chat is 605px tall (at most the screen height less 150px, `src/style.css`), so the greeting and
the AI note and all five choices show without scrolling. On screens under about 815px tall it covers the right end of
the site header while open. On screens 480px tall and under (a phone on its side, a zoomed page) both chats take the full
height at the right, over their launcher, so the text box stays in view.

- The site chat is styled by two stylesheets, both loaded: `bytes-website/style.css` (linked from `index.html`, holds the
  phone rules) and `bytes-website/src/style.css` (imported by `main.js`). A limit in one can undo a rule in the other,
  so check both.
- While a phone's keyboard is up, `fitToView` (in `src/main.js` and `widget.js`) sizes the chat to the part of the screen
  still visible. A test on a desktop browser cannot prove the keyboard behaviour; a real phone is the only proof.
- On a phone the site hides its chat while the cookie banner is up (560px and under), so a local check has to answer the
  banner first.

**Site menu on phones.** The burger menu covers the screen and closes when one of its links is tapped. The listener is
in the mobile-menu code in `src/main.js`. Links to a section scroll without changing the page address (`initSmoothScroll`),
so anything that waits for the address to change will not run after a tap on one of them.

### Chat widget and chatbot-api

- **Website gate (`siteGate`).** A bot answers only on its saved websites, plus `web.bytesfx.com` for previews (and
  `localhost` when `ALLOW_LOCALHOST=1`). Elsewhere the chat gets a 403. The Bytes bot (`default`) answers on
  `web.bytesfx.com` and nowhere else. A client bot with an empty website list answers nowhere: nothing is saved
  automatically, so a site that reached the bot first cannot claim it. The owner is told once, through
  `/api/webhooks/domain-unlisted`, and adds the website themselves. Onboarding requires a website, so only bots set up
  before that rule have an empty list.
  - The 403 carries no CORS header, so the browser keeps the body from the page. The widget shows its own
    "not connected" message for a response it cannot read.
- **Question order:** need, then name and email in one question, then timeline, then budget. The email is asked for
  twice at most. The design notes are in the "Chatbot Conversion Design" artifact,
  `https://claude.ai/code/artifact/dc745756-cf9a-4083-99c7-3dc8d084490c` (private to the owner's claude.ai account;
  ask the owner for a copy).
  - **Which bot a client gets.** The Bytes bot is only the one on web.bytesfx.com: `client:default` in KV has no
    `systemPrompt` of its own (checked 27 Oct 2026), so it runs the prompt in the code (`HOUSE_ABOUT`, `HOUSE_STEPS`,
    `HOUSE_FACTS`, `HOUSE_RULES`). A client bot is a separate record with its own prompt, mode, model and website
    list. It uses its own saved prompt when it has 40 characters or more once the unfilled `[blanks]` lines are dropped
    (sign-up writes one), and otherwise a neutral one built from its company name, services and booking link
    (`clientDefaultParts`). Either way it speaks only for that business, and never for BytesFX: the Bytes facts,
    prices and contact details are in the house prompt alone.
  - Scripted bots, the Bytes bot and an AI bot with no prompt of its own (`clientDefaultParts`) all follow this order.
  - A client's AI bot with its own prompt (40 characters or more, once lines with unfilled `[blanks]` are dropped)
    follows that prompt. For the Bytes bot, any saved prompt counts. The sign-up prompt (`starterPrompt` in
    `public/onboarding/main.js`) asks only for name and email, so a bot left on it does not ask for timeline or budget.
- **Service choices.** When a chat opens, both chat boxes show the bot's services as buttons under a one-line greeting,
  then a quieter button that puts the cursor in the text box: "Other / not sure" on the Bytes site (the contact form's
  last option), "Something else" in `widget.js` for clients.
  - The list comes from `/public/config` (`services`: 8 at most, 60 characters each). The Bytes bot falls back to
    Website development, Website Upgrading, Application development, Chatbot solutions (`HOUSE_SERVICES`, the contact
    form's names) when none are saved in Settings → Services. A bot with no services shows no buttons.
  - A tap sends the service name as an ordinary first message, so it counts toward the 10 per chat and 30 per day.
    Script bots match it exactly (`matchService`). AI bots are told which choices are on screen (the `CHOICES` part of
    the prompt).
  - The buttons appear only for a new chat, and disappear as soon as a message is sent.
- **AI note.** When AI writes the replies, every chat box says so above the messages, before the first one: "You're
  chatting with an AI assistant, not a person. It can make mistakes." There is no setting to switch it off.
  - It goes by `usesAi`, which chatbot-api works out from the bot's mode and sends with `/public/config` and with every
    reply, so it follows a bot that changes mode while a page is open. Scripted bots show nothing. An error carries no
    `usesAi` and changes nothing. If the settings can't be read, `widget.js` says "Replies here may be written by AI."
  - On the Bytes site the note is part of the page (`#chatAiNote`) and links the privacy policy. In `widget.js` only the
    Bytes bot (`default`, on the 404 page) gets that link: a client informs their own visitors.
  - Every AI bot is also told to say that it is an AI assistant when asked (`HONEST_RULE`), whatever name its own prompt
    gives it. The leak guard leaves that rule out, and what it says in place of a leaked reply also says that it is an AI.
  - In `widget.js` the note has a tag of its own (`<bfx-ai-note>`): on a client's site, page-wide styles for `<p>` or
    `<div>` hid it or pushed the × out of view, and scripts that remove empty ones removed it. The reply is shown before the note is updated, so the note can't cost a reply.
  - Undoing it: website first, or both together. With only chatbot-api undone, scripted bots say that AI may write.
- **Keyboard on phones.** On touch devices neither chat selects its text box when it opens, so the keyboard stays down
  and the greeting and choices have the screen. Both text boxes are 16px on touch devices, because iPhones zoom in on
  smaller ones.
- **Off-topic and spam.** The AI starts each reply with a hidden label: `[business]`, `[offtopic]` or `[spam]`. The code
  removes it and stores it in `chat_logs.flag`. Spam closes the chat at once, and so does a second off-topic message.
  Without AI, a message with no letters or numbers, or with 3 or more links, gets a nudge.
- **Lead capture.** A lead is saved on the message that carries the email. Never from spam, and never for a placeholder
  address such as `test@test.com`. One lead per chat, and the same email on the same bot is not saved twice within 30
  days. One SQL statement checks all of this and saves, so two chats sent at the same moment cannot both pass. Just
  before it, `keepLead` looks up the addresses given in earlier messages (the first in each, without the business's own):
  when one is already a lead of that bot from the last 30 days, this is a returning customer, another address is most
  likely somebody they name, and the chat makes no new lead. Two addresses in one message don't count as that.
  The visitor is told that the team will reply, so the business is then emailed a link to the chat
  (`/api/webhooks/returning`), at the alert address: once for each chat, at most 3 a day for one lead and 20 a day for one
  business (at most 10 of them for leads who never confirmed their address). The email has the lead's address, and their name once they have confirmed that address (until then a name is
  whatever a visitor typed). It has no words from the chat and nobody else's address. The link is
  `/dashboard/?view=chat-<message id>`: it lasts through signing in (15 minutes, same browser) and opens that chat, however
  old (`chat-link.js`). `chat_alerts` remembers which chats were told of, for 3 days.
  An address may have an apostrophe between letters or digits (`pat.o'brien@`); the curly one that phones type is stored
  as a straight one, in chats and from the contact form.
  - AI bots: the chat fallback (Manage Clients, "Default models"), or Claude Haiku 5.5 on Anthropic's own API when none is
    chosen, reads the chat for name, need, budget and timeline. The lead is saved first, in the visitor's own words, and
    filled in by that read, so a slow or failed read can't cost the lead (a read gets 15 seconds). Every later message is
    added to the summary ("They then wrote: ...") and then read too; a read that works takes the place of those words, and
    one that fails, or a message no model answers, leaves them there. The need is kept short (it is the Service on the lead and
    goes into campaign subjects and proposals); what else they asked about goes in the summary. A Service longer than 120
    characters, from any bot, ends at its last whole phrase or word (`phrase`). Because the lead is saved before its name is read, the confirmation email opens "Hi there".
  - A chat with no lead of its own (a limit, a deletion) gets one only on the message that first gave the email, two
    messages later, or on the first answer after one that no model could give. Later messages may name somebody else.
  - `leads.details_at` is when the chat was loaded for the read that filled in the details: a read of an older state only
    fills in what is still empty. Once a lead has replied by email (`last_reply_at`), its budget no longer changes from the
    chat; a new one is written in the summary.
  - The bot and the reader see the last 6 hours of a chat. When a chat began before that, a read does not replace the
    summary: the visitor's words are added to it. An email given before that is not seen either: until it is typed again,
    what is said does not reach the lead.
  - A budget of 1,000 or more puts a new lead in Priority (`highBudget`), in any currency and on every plan. Budgets are read
    in one place, `public/dashboard/budget.js`, also for the totals and sorting on the Leads board and in Analytics
    (`budgetAmount`): the highest amount in the text counts ("£800 to £1,500", "5k", "1.500 €"), an amount that was changed
    since does not ("changed from £500"), and a phone number or a year is no amount. "Under £1,000" is not high. A budget that comes later does the same for a lead that is still in the Inbox, unless the
    budget before it was high already, so a lead that was moved back stays there. Leads who confirm their email or reply to
    one also go from the Inbox to Priority, whatever their budget.
  - When no AI model answers, the visitor is told so and asked for a name and email. The message is still logged, and the
    lead is saved without AI, in the visitor's own words (`noAnswer`). The next AI answer fills in its details.
  - BytesFX is emailed when an AI company refuses for lack of credit, and when no model answers a visitor or can write an
    email (`aiTrouble` in chatbot-api, `/api/webhooks/ai-trouble` in crm-api). At most one email a day for each problem.
  - Script bots: the script updates the lead as timeline and budget arrive.
  - An update never replaces a known value with an empty one, and never changes the email. It is one statement
    (`updateLead`).
  - Nothing a visitor can see depends on the `leads` table. Every visitor who gives an email gets the same confirmation
    sentence, and the lead is saved after the reply has gone (`keepLead`, in `ctx.waitUntil`). Otherwise a reply would
    reveal whether an address is already a lead for that business.
  - A visitor may close the page before the reply. The whole request is given to `ctx.waitUntil` from its start (`fetch`
    around `site.answer`), so it gets up to 30 more seconds: the message and the lead are still saved.
- **Prompts.**
  - The Bytes prompt (`HOUSE_ABOUT`, `HOUSE_STEPS`, `HOUSE_FACTS`, `HOUSE_RULES`) is used only for `default`, and only
    while no usable prompt is saved for it: any saved prompt with text left, once lines with unfilled `[blanks]` are
    dropped, replaces it. Plan prices and the trial length are
    filled in from `plans.json`.
  - Client bots without a usable prompt get `clientDefaultPrompt()`, built from company name, services and booking link.
  - Every AI bot, clients' own prompts included, also gets the security rules, the topic rules and a `THIS TURN` block
    (message number, whether an email was given, the confirmation sentence to say when the email arrives, and, from the
    second reply on, not to open like an earlier reply: thanks and the visitor's name open one reply at most).
  - The leak guard (`leaksPrompt`) covers the instructions only, so a reply can quote prices and links.
- **Scripted bot (`scriptedTurn`).** Works out where a chat is by replaying the visitor's messages from `chat_logs`. It
  cannot answer questions and says so.
- **Where the chat sends people.** The contact form (`#contact`) on the Bytes website, or a client's booking link. When a
  client has no booking link, the reply is "the contact form on this website". LinkedIn is offered only when a visitor asks
  for a person.

**From a visitor's message to a saved lead:**

```mermaid
flowchart TD
  msg["Visitor sends a message"] --> rate{"Under the per-minute limits?<br/>8 per visitor, 300 per bot"}
  rate -- no --> fixed["Fixed reply, not logged"]
  rate -- yes --> len{"500 characters or fewer?"}
  len -- no --> fixed
  len -- yes --> day{"Under the daily limits?<br/>30 per visitor, the mode's cap per bot"}
  day -- no --> fixed
  day -- yes --> ended{"Chat already ended by spam<br/>or a second off-topic message?"}
  ended -- yes --> closedReply["Fixed reply: the chat is closed"]
  ended -- no --> count{"Fewer than 10 messages<br/>in this chat?"}
  count -- no --> late["Fixed reply<br/>a first email given now is still saved,<br/>and words after an email go on the lead"]
  count -- yes --> mode{"Bot mode"}
  mode -- scripted --> script["Next scripted question<br/>services matched exactly"]
  mode -- AI --> ai["AI reply, with a hidden label"]
  ai -- "spam, or a second off-topic" --> closed["Chat closed"]
  ai -- "business, or a first off-topic" --> reply["Reply shown"]
  script --> email{"First email in this chat?"}
  reply --> email
  late --> email
  email -- no --> done["Chat continues"]
  email -- yes --> checks{"No lead from this chat yet,<br/>no address given so far a lead<br/>of this bot in the last 30 days,<br/>under 3 new leads per visitor per hour?"}
  checks -- yes --> saved["Lead saved after the reply has gone"]
  checks -- no --> notSaved["Not saved"]
  notSaved -- "a recent lead's address, in a new chat" --> told["The business is emailed a link to the chat"]
```

Either way the visitor sees the same confirmation sentence, so a reply never shows whether an address is already a lead.

### Leads, the close-the-sale flow and email

**Leads board** (dashboard, Leads): a Kanban board with Inbox, Priority, Opportunity, Campaigns and Closed columns, plus
filters, CSV export and a lead drawer.

**Close-the-sale flow** (crm-api sales section: `startCloseFlow`, `handleInboundEmail`, `handleSalesCron`):

1. **Verification and questions.** The lead confirms their email. They then get a **questions email** in a thread: five
   questions, the fifth optional (examples and references). Replies go to `reply+<token>@reply.bytesfx.com`. A reminder is
   sent after 2 days.
2. **Replies** arrive through Email Routing and are stored as evidence. Attachments go to R2. Only images, PDFs and Office
   files are kept, up to 10 MB per file and 25 MB per lead. Anything else is skipped, and the lead is asked for a Drive or
   Dropbox link.
3. **Brief.** An AI reads the reply for need, goals, budget, timeline, references and links. Anything missing is asked for
   **once**. If there is no answer after 3 days, the proposal is drafted with `[blanks]` in it.
4. **Proposal.** Drafted for every lead who replies, and **never sent automatically**: by AI on a trial, on a paid plan and
   for BytesFX's own leads, else from the template (`aiProposals`, since 27 Dec 2026). The owner edits it in the
   drawer. Send is blocked while any `[blanks]` remain. Once sent, the lead moves to Opportunity, gets up to three
   follow-ups if they stay quiet (days 3, 7 and 12, see "Framework campaigns" below), and a "yes" reply is flagged.
5. **Won or Lost** records an amount or a reason. Analytics shows reply rate, win rate, revenue won and time to close.
6. **Stop rules.** Follow-ups stop on a reply, on Won or Lost, or on unsubscribe. Every automatic email after the
   questions email carries an unsubscribe link and a `List-Unsubscribe` header.

```mermaid
flowchart TD
  confirm["Lead confirms email"] --> q["Questions email in a thread<br/>5 questions, the 5th optional"]
  q -. "no reply after 2 days" .-> remind["One reminder"]
  q --> replied{"Lead replies?"}
  remind -.-> replied
  replied -- yes --> store["Reply stored as evidence<br/>attachments to R2"]
  store --> brief["AI brief: need, goals, budget,<br/>timeline, references, links"]
  brief --> missing{"Anything missing?"}
  missing -- no --> draft["Proposal drafted: by AI,<br/>or from the template on Free"]
  missing -- yes --> ask["Missing items asked for once"]
  ask -- "lead answers" --> draft
  ask -- "no answer after 3 days" --> blanks["Proposal drafted with [blanks]"]
  draft --> owner["Owner edits and sends: never automatic<br/>Send is blocked while [blanks] remain"]
  blanks --> owner
  owner --> opp["Lead moves to Opportunity<br/>up to 3 follow-ups: days 3, 7 and 12"]
  opp --> outcome{"Outcome"}
  outcome -- Won --> won["Amount recorded"]
  outcome -- Lost --> lost["Reason recorded"]
```

**Built-in follow-ups** (`generateRuleSequence`, copy in `crm-api-worker/src/frameworks.js`): three short emails in the
business's name, mentioning the service the lead asked about, on days 1, 3 and 6. `autoSequence` uses them when the
campaign mode is `rule`, when it is `ai` but the plan has no AI follow-ups, and when the AI write fails. Mode `manual`
sends nothing automatically. The Bytes site can store its own version as a row in `email_templates` called "Standard
Web Design Sequence" under client `default` or `agency_demo`. It is optional, and a template under any other client is
never used for Bytes. A stored template is sent as it is, with no P.S. lines.

**Framework campaigns** (built 1 Nov 2026, `crm-api-worker/src/frameworks.js`). Every email that works towards a close
follows a marketing framework, built only from what the lead told us and what the business saved as true. A lead gets at
most 7 of these emails, fewer when they reply, are marked Won or Lost, or unsubscribe.

- **Proof and offers** (sales settings, every role can save them): work you can point to (up to 5 lines, each with an
  optional https link), how you work, what you commit to, a free first step, and a reason to act now, which must have
  an end date. Code puts this text into emails word for word. It never goes into an AI prompt, and chatbot-api's
  `/public/config` never returns it. An empty box means that part is skipped. Square brackets are refused in the
  proof, "how you work" and commitments, because in a proposal they mark blanks that block Send.
- **Campaign** (the lead has not answered the questions email): email 1 names the problem, email 2 contrasts before
  and after, email 3 explains how we'd do it and asks for one next step. Days 1, 3 and 6, for AI and built-in emails
  alike. The first saved proof item is added as a P.S. under email 2, the free first step under email 3.
- **Proposal:** a "Why this works for you" section after "What you need". The fallback template leaves it as a
  `[WHY THIS FITS THEIR GOALS]` blank. When saved, "How we work", "Work you can see" (the first two proof items) and
  "What you can count on" go in just before "Next step". They are added after the check that sends AI text holding a
  link or a price to the fallback template, so a saved link or price never triggers it.
- **Follow-ups after a sent proposal** (task kinds `proposal_nudge`, `proposal_nudge_2`, `proposal_nudge_3`):
  - Day 3: did you receive it, reply YES, plus the first proof item when one is saved.
  - Day 7: the reason to act now and its end date. Skipped when none is saved or the end date has passed.
  - Day 12: the last email, plus the saved commitments.
  - They are handled before the cron's `replied_at` check, because every proposal lead has already replied. Any reply
    after the proposal cancels the rest.

**Email that reaches the inbox.** Gmail's tab placement is the mailbox's own decision. The parts the code controls:

- The confirmation email ("Please confirm your email") and the lead's thread ("Your enquiry with <business>") are two
  separate conversations on purpose. The owner decided this on 12 Oct 2026. Do not merge them.
- The three places that tell a visitor to look for these emails also mention Promotions and Spam: the chat's
  confirmation sentences (`CONFIRM` in chatbot-api), the website form's thank-you message (`src/main.js`), and the page
  shown after confirming (`confirmedNext` in crm-api).
- The questions email carries no unsubscribe link and no `List-Unsubscribe` header (`optOut: false`). It answers the
  enquiry the lead has just confirmed. Those two things are what a mailbox reads as bulk mail.
- Greetings: every email opens with the lead's first name. A lead who gave no name shows as "Visitor" in the dashboard,
  and emails then say "Hi there,".

**Screens a lead reaches from an email link** (crm-api `verifyPage` and `PAGE_CSS`): confirm, confirmed, a link that
cannot be used, an error, and the two unsubscribe screens. They share one frame.

- The look follows the website's own colours and fonts, copied by hand from `bytes-website/src/home.css`. A change to the
  site's palette has to be copied here too.
- They serve every client's leads. The business's name shows as text. There is no BytesFX logo and no per-client colour.
- No script runs on them. Opening a link only shows a button, and the POST does the work, because email scanners open
  every link. For the confirm link, a second press or opening it again shows "Link already used". A second press of
  Unsubscribe shows "You're unsubscribed" again, because that link's token is not erased.
- How to see them on your machine: [Preview email-link pages](how-to/preview-email-link-pages.md).

**Brand name.** The product is BytesFX in everything a client sees: emails, the widget badge, the dashboard, onboarding,
the login setup page and authenticator apps. The old name was replaced on 11 Oct 2026.

- Emails name the business from the bot's saved company name (`companyNameFor`). With no name saved, the Bytes bot
  (`default`) and the demo client `agency_demo` fall back to "BytesFX"; other clients get no name. A sender with no
  name saved also goes out as "BytesFX".
- The crm-api `brand` test fails if the old name appears under `chatbot-api/` or `bytes-website/`, even when it is split
  across tags. Besides the test file itself, two places are allowed: the chat worker's repair of badge links saved under
  the old domain, and the data fix below.
- Stored email text is not changed by a deploy. The one-off fix is in `crm-api-worker/data-fixes/`. How to run it is in
  [Run a data fix](how-to/run-a-data-fix.md).

### Analytics (cookieless)

- `public/track.js` sends one beacon per page view to crm-api's `/api/public/pageview`. Nothing is stored in the browser.
- Visitors who send Do Not Track or Global Privacy Control are not counted.
- A page view is counted only from an `https` address in crm-api's `ALLOWED_ORIGINS`. The reply has to be marked
  `cross-origin`, or the browser blocks it and logs a failed request on every page, although the view is already saved.
- The country comes from Cloudflare (`cf.country`). The IP address is not stored with the record. Records are deleted
  after 400 days (about 13 months).
- Pages served over `http` (a local copy) and the dashboard send no page views (`track.js`).
- The dashboard's Analytics page shows chat, lead and visitor statistics, and the sales results. The Countries card
  shows the top 10.

**Where sign-ups come from.**

- A visitor who arrives from a tagged link (an ad's `utm_source` / `utm_campaign`, or a badge's `ref`) keeps the tag
  on each link to another page of the site, because `track.js` adds it when the link is clicked. It does not do this
  for links within the same page, the dashboard, downloads or other sites, nor for a link that already has a tag.
  Nothing is stored in the browser.
- `onboarding/main.js` reads the tag when the page loads, before `track.js` (deferred) clears the address bar, and
  sends it with `/api/register` as `source` and `campaign`.
- crm-api saves it on the client's `crm_settings` row, under the same names visits get (`utmSourceName`). The source is
  cut to 60 characters and the campaign to 80, with control characters removed.
  - `''` means no tag, or a request that sent `DNT: 1` or `Sec-GPC: 1`. The page also sends nothing for those browsers.
  - `NULL` means the client signed up before this was recorded, or was created another way. Those clients are left
    out of the counts.
  - Saving the tag can never stop a sign-up.
  - `/api/crm-settings` leaves both fields out of a client's own settings.
- Analytics → Visitors has a "Sign-ups by source" table. It shows the period's sign-ups by source and by campaign,
  each beside the visitors that source brought on first pages, and the rate between them.
  - "Not tagged" has no rate, because its visits are split between Direct and the referrer names.
  - A source's visitors also include untagged visits from the same site, so its rate can read low.
- A Google, Facebook or LinkedIn sign-in leaves the onboarding page and comes back from the callback without the tag in
  the address. So the page adds the tag to its own sign-in start (`/api/auth/:provider?n=<nonce>&source=&campaign=`).
  - crm-api keeps it in `OAUTH_TOKENS` as `signin_tag:<nonce>` for 10 minutes, the life of the sign-in's state
    (`keepSigninTag`). Not for `DNT: 1` / `Sec-GPC: 1`, an untagged sign-in, or a dashboard login. The redirect to the
    provider carries no tag.
  - The start needs no sign-in, so one network address keeps at most 5 tags an hour (`overIpLimit`, counter
    `rl:signin-tag:<ip>`, separate from sign-ups' `rl:register:`). Past that the sign-in goes on without the tag.
  - The callback takes it (and deletes it) into the `exchange:` record, and `/api/auth/exchange` returns it with the
    name and email (`takeSigninTag`). The page adds it to its tag unless the browser opted out, and register saves it
    as above.
  - A store failure at either step drops the tag, never the sign-in.
- The privacy policy says so in section 8 (added 1 Nov 2026). Change that sentence if this changes what is saved.
- Tests: crm-api `signup` and `signin` suites. The browser side was checked with Playwright, which is not part of the
  test run.

### Settings and Manage Clients (dashboard)

- **Settings** (admin, for the Bytes website): bot behaviour and mode, services, sales follow-up (with Proof and
  offers), the website email sender, and the status bar (reply tracking and file storage, with a warning at 8 GB).
- **Manage Clients** (admin): plan and trial, bot mode, model and effort, services and chatbot settings, a test lead,
  and **Delete client**, which needs a typed confirmation and removes the D1 rows, R2 files and KV keys.
  - **Order:** Stripe, the "deleted" row, files and tables, settings, the owner's data, files and tables once more, then
    sessions and sign-in keys. The owner's two-step sign-in is not touched before the settings are gone.
  - **If a step fails** the answer has `unfinished: true` and says whether the client still works. Deleting them again
    finishes it. If the client no longer works, the list shows **Deletion not finished**.
  - **Late leads and chats:** the chatbot can read a client's settings for about a minute after they were deleted. The lead
    webhooks answer 410 for such a client and send no email, and the hourly job (minute 7) removes what came in, for 2 days.
  - **The client ID can't be used again:** saving chatbot settings for it is refused (409). BytesFX's own IDs,
    `default` and `agency_demo`, can't be deleted and are never counted as deleted.
  - A new table with client data must be added to `CLIENT_TABLES` in `src/index.js`.
- **Deleting a lead, and finding a person** (`find-person.js`; `DELETE /api/leads/:id`, `POST /api/people/find`,
  `DELETE /api/chats/:id` in crm-api).
  - "Delete lead" deletes the lead's files, then in one database batch the lead, its emails and tasks, and the chat that
    made it (`?chat=1`). A chat where the visitor typed anything like another address is kept (`holdsOther`), because two
    people may have used one screen: the note says so. A lead from the contact form has no chat.
  - The note afterwards counts what still holds the address and leads to **Chat Logs → Find a person**: every lead and
    chat of one client that holds exactly that address, from any date, to read and to delete one by one. A lead also shows
    when only its details, emails, campaign or file names mention the address (`own: false`), or when a chat on the list made it under another
    address (`byChat`). Close matches (`near`: joann@ for ann@, or a missing space after the address) come last, marked,
    and are not counted as holding it. It can't find a chat that holds a name or phone number only.
  - Chat rows from today (UTC) are emptied and flagged `deleted`, not removed, because the daily limits count rows. They
    hold only the time and the visitor code. **Every query that shows or counts chats for people needs `NOT_DELETED`**;
    the two limit counts in chatbot-api must not have it.
  - A deletion leaves marks (`deletion_marks`, `src/deletion-mark.js`, one file used by both workers): a keyed hash of the
    client and address, and the chat's id. chatbot-api saves no lead from an address typed before the mark, so an open
    chat or a message on its way brings nobody back. Typed again after it, it is a new enquiry. When the marks
    can't be read, a lead is saved as if there were none.
  - **A deletion ends the chats it touched** (`endedByDeletion` in chatbot-api): the next message starts a new chat with
    nothing of the old one in it, so what comes next is an enquiry like any other and holds nothing typed before. That is
    the deleted lead's own chat if it was kept, and a chat that held the address when it was deleted, once the address is
    typed in it again (unless it has a lead of its own by then). Apart from this and the check above, no rule about leads
    knows of deletions: keep it so.
  - Accepted: a message still being answered when its chat is deleted is not kept, whoever wrote it, and one in another
    chat may be saved just after the count.
  - "Delete chat" sends how many messages the page showed. If the chat has grown since, it is shown again first (409).
  - Whatever saves or sends for a lead looks it up again first (`leadGone`, `LEAD_THERE`). **New code that emails a lead or
    stores something for one must do the same.**
  - Copies outside the database are not touched: enquiry and reply alerts in mailboxes, and backups (up to 30 days).
- **AI cost** (Manage Clients, admins only): what AI cost in a month, by client and by model, as an estimate in US dollars.
  - chatbot-api makes every paid AI call and counts it (`counted` in `chatbot-api/src/costs.ts`): chat replies (`chat`),
    reading a chat for the lead (`lead`), emails and proposals for crm-api (`email`), and tests of a model (`test`, always
    under `default`). Each call adds to a row of `ai_usage` in `waitUntil`, so a failure is logged and the reply still goes.
  - The counter travels on the `env` handed to the call (`onSpend`), never in a shared variable: chats of many clients run
    at once in one worker. A new kind of AI call must be handed `counted(...)`, or it is not counted.
  - OpenRouter says what it charged and that figure is used. For the others it is tokens times the price that day
    (`MODEL_CATALOG`, long prompts and announced price changes included). Input that a company read from its own cache is
    counted at the full price. An answer with no text is paid for too, so it is counted. A call with no usage or no known
    price is counted in `unpriced` and shown as such, never as free.
  - `client_id` is `default` for BytesFX, `''` when the caller named no client, and `(deleted)` for deleted clients: deleting
    a client moves its rows there (`unnameAiCosts` in crm-api), so a month's total stays right with no client's name on it.
  - The table holds numbers only: no words from a chat or an email, and nothing about a visitor. Days are UTC.
  - This only reports costs: it changes no limit. The AI companies' own bills are the exact figure.
- **Client Chatbot page:** install code and websites, behaviour (read-only), services, campaigns and sales follow-up
  (with Proof and offers), and the email sender.
- **No email sender yet** (since 2 Nov 2026). There is no shared agency sender, so a client without their own sends
  nothing: no confirmation email to leads, no lead alerts, no follow-ups. A red banner on every dashboard page says so,
  for clients only, until `/api/chatbot/status` reports `mailReady` (`loadMailBanner` in `public/dashboard/main.js`). Its
  button opens the Email Sender card, where numbered Resend steps are open while no sender is set up. `mailReady` means
  the fields are filled in, not that sending works; Send Test Email proves that, and the steps end with it. The status
  route resolves the sender as sending does (`getMailSettings` wraps `mailSettingsWithSource`), so if an agency sender
  is ever saved, the banner hides for the clients who would then send through it. Sign-up's
  "Your bot is ready" screen and its follow-up emails choice say the sender is connected in the dashboard.

### Scheduled jobs (crm-api crons)

crm-api's only cron trigger runs every minute (`wrangler.toml`). The hourly jobs run on the run whose minute is 07 (UTC).

- **Every minute:** verification emails, drip sequences, sales tasks (reminders, checkpoints, detail timeouts, the
  three follow-ups after a proposal), trial expiry (Free → scripted), and the emails to BytesFX about payments (section 6;
  nothing without a Stripe key).
- **Hourly, at :07 UTC:** what deletions leave behind (`cleanupDeleted`: chat rows emptied before today, marks over 7 hours
  old, emails and tasks whose lead is gone), page-view retention, lead-file cleanup (90 days after Lost, or after 90 quiet days; Won keeps
  its files), and the one-time mode migration.
- **Daily, at 03:07 UTC:** the billing check (section 6, "Payments"). It does nothing without a Stripe key.

chatbot-api also has an hourly cron trigger, but its handler does nothing on purpose: crm-api sends the drip emails, so
the two workers never both work through a sequence.

---

## 8. External setup

Done already. Repeat only if the account changes.

- **Email Routing** for `reply.bytesfx.com`: subdomain added with MX records, **subaddressing on**, and the rule
  `reply@reply.bytesfx.com` → Worker `crm-api`. Settings → status bar shows "Reply tracking on".
- **R2** bucket `bytes-lead-files`.
- **Resend** key set for the website sender.
- **Error alert** (created 2 Nov 2026): the Cloudflare notification "BytesFX: Worker error (crm-api, chatbot-api)",
  type Real-Time Issue (Workers Observability), emails the owner when Issues detects a new or returning issue on a
  Worker that has Issues on. Find it under Observability → Alerts → Platform Notifications. It is enabled, it has
  **no filter** (so any issue on crm-api or chatbot-api counts), it emails fbmacagba@gmail.com, the email destination
  is eligible and ready, and nothing silences it.
  - **Checked 3 Nov 2026.** The test send now succeeds (it failed with an internal error on 2 Nov), and a manual
    notification about a real issue is recorded on that issue as `status: succeeded`. Two emails were requested on
    3 Nov 2026 at 17:11Z: the policy test send, and a notification about the active chatbot-api issue below.
  - The alert-history feed shows **0 entries** — and still 0 after a successful test send. So an empty history is not
    evidence that no email was sent; the owner's inbox is the only proof.
  - The issues it watches for are real and current: **crm-api has had no issue at all**, while **chatbot-api has 5
    active issues with 444 occurrences**, all of the type "Potential vulnerability scan" — outside scanners probing
    the worker (for example `GET /.git/config`), not our code failing. They first appeared on 2 Nov 2026, between
    02:58Z and 13:01Z, after the alert was armed, and the newest occurrence was 3 Nov 2026 at 16:52Z. Those are the
    occurrences an alert should have fired on.
- The setup guide (deploy steps, keys, Resend, Email Routing) is in the artifact
  `https://claude.ai/artifact/DobRk3xrWQUcF73NJ5jkCo` (private to the owner's claude.ai account; ask the owner for a
  copy).
- Production data was reset on 10 Oct 2026, and again on 2 Nov 2026. The second reset deleted the two test clients
  (fb-mac-114dc095 and fb-mac-23d780b3) with the Delete client button and emptied the leads, lead messages, email
  sequences, chat logs, page views and settings history. The 4 admin accounts, the plans, automations, roles and email
  templates were kept, and agency_demo is the only client left.

---

## 9. Testing and checks

Requires **Node 22.5 or newer** (the tests use `node:sqlite`). Run `npm install` in each worker's folder first.

| Check | Command (from the folder shown) | What it proves |
|---|---|---|
| crm-api tests | `bytes-website/crm-api-worker`: `node test/run.mjs` | All 21 suites (430 checks on 2 Nov 2026) |
| One or a few crm-api suites | `node test/run.mjs flow plans` | Only the named suites |
| chatbot-api tests | `chatbot-api`: `node test/run.mjs` | 3 suites: `chat` (whole requests to the chat endpoint), `gate` (website gate), `scripted` (143 checks on 1 Nov 2026) |
| Typecheck | `chatbot-api`: `npx tsc --noEmit -p .` | TypeScript types |
| Bundle check | `bytes-website/crm-api-worker`: `npx wrangler deploy --dry-run --config wrangler.toml` | Nothing is deployed. It should list the DB, KV, R2 and LLM bindings. "No bindings found" means it checked the website worker instead |
| Website build | `bytes-website`: `npm run build` | Builds the homepage and the AI chatbot page, copies `public/`, and runs the consent and chatbot-page checks |

The crm-api suites, with what they cover:

| Suite | Covers |
|---|---|
| `flow` | Close-the-sale |
| `prop` | Proposals |
| `files` | Attachments and completeness |
| `delc` | Delete client |
| `clientdel` | Delete client when a step fails: a second try finishes it, a client who is still there keeps working, late leads and chats go, the ID can't be used again |
| `locked` | Leads over the plan's limits, with the chat worker running too: kept, updated, opened, told of, found, deleted |
| `leaddel` | Deleting a lead or a chat, with the chat worker running too: what goes, what may not come back, Find a person |
| `aicost` | What AI costs: who may read it, by month, whose cost an email is, and a deleted client's |
| `sec` | Security |
| `t` | Auth and onboarding |
| `modes` | Plan-based modes |
| `plans` | Plan limits |
| `site` | Signup website, the "used on a website that is not on your list" alert, and a new client's alerts going to their sign-up email |
| `brand` | The BytesFX name in emails and code, and the one-off data fix |
| `seq` | Follow-up emails that are not AI-written |
| `limits` | How long own leads, own chats and a deleted account's details are kept |
| `frame` | Framework campaigns: Proof and offers settings, campaign emails, proposal blocks, follow-ups after a proposal |
| `pv` | Page views from the website |
| `greet` | How emails greet a lead, with and without a name |
| `find` | The screen after confirming, and the questions email it names |
| `pages` | The screens reached from an email link |
| `local-origin` | The session cookie is not honoured from a local port |
| `signup` | Where sign-ups come from: the ad tag saved at sign-up, and the "Sign-ups by source" counts |
| `signin` | The ad tag kept through a Google, Facebook or LinkedIn sign-in |
| `errors` | The error handler's log line (names the method and route, never the query string; the caller gets only the generic reply), crm-api's errors-only logging, and Workers Issues on for crm-api and chatbot-api |
| `history` | Settings change history: what changed (secrets never kept), who and what made each change, sign-up and automatic changes, sign-up staying a strict create (a second sign-up racing for a taken client ID is refused), a failed recording not failing the save, the admin read endpoint, client delete, the 2-year cleanup, and a guard that every settings write goes through the save functions |

The suites run the worker in Node with `node:sqlite`, with mocked KV, R2, mail and LLM. They run against a scratch copy in
`test/.build`, which is git-ignored. The runner treats every `.mjs` file in `test/` (other than `run.mjs`) as a suite, so
keep helper scripts elsewhere. On Windows that folder can stay locked while a local server holds it open, so stop any
local server before running the tests.

**UI checks:** follow the screenshot workflow in `CLAUDE.md`. Use Playwright against `vite preview`, with crm-api and the
model-catalogue requests mocked. Never point a UI check at production.

---

## 10. Conventions

- **Plans live in one file.** Change prices and limits in `plans.json` only.
- **Admin-only settings stay admin-only.** Bot mode, model and effort are never changed by a client's save.
- **No inline scripts.** The Content Security Policy in `public/_headers` allows only the site's own scripts
  (`script-src 'self'`). Styles and fonts may also come from Google Fonts, and pages may call only crm-api and
  chatbot-api (`connect-src`).
- **Fonts and the cookie policy.** The pages link Google Fonts, but on `web.bytesfx.com` Cloudflare replaces the links and
  serves the fonts from `/cf-fonts/` (seen on every public page on 28 Dec 2026). crm-api's own pages (confirm an inquiry,
  unsubscribe) are on another address and still load them from Google. The cookie policy (section 6) says both, so change it
  if that Cloudflare setting or those pages change.
- **Design follows `CLAUDE.md`:** a custom palette, layered shadows, no `transition-all`, and hover, focus and active
  states on every clickable element.
- **No em-dashes in what a customer reads.** The owner's rule, from 27 Oct 2026: the em-dash (—) is not used in the
  site's pages, the dashboard, the onboarding, the chat replies, the share text or the legal documents. Use a colon,
  a full stop or parentheses instead. Code comments, CSS comments and the internal docs are not customer-facing, so
  they keep theirs.
- **Branches and pull requests:** work on a branch, run the tests in section 9, commit, push, and open a pull request.
  Merge with **squash**. Each merge to `main` deploys automatically, so check the "Deploy Agency" action. If a
  merge gets no run at all (GitHub lost #151's push during an outage on 2 Dec 2026), redeploy `main` by hand with
  `gh workflow run "Deploy Agency" --ref main`.
- **The commit gate (aramid).** Git hooks run aramid on every commit and push (see `ARAMID.md`). Run
  `aramid check --staged` before committing. Never pass `--no-verify`: it switches off the secret scan too. A result
  that lists "skipped (degraded tools)", such as a `gitleaks-inline` timeout, is not a pass: run it again.
- **Commit messages:** a clear subject, then a bullet body. Do not put AI model names in commits or pull requests.

---

## 11. Open items and known gaps

The owner's full list, with the detail, is in `HANDOVER.md` section 11. The main points:

- **Payments.** Payment through Stripe is built and was tried in a Stripe sandbox in December 2026 (section 6, "Payments").
  Nobody can buy yet: live mode is not set up. Plans are set by admins until then.
- **Test clients.** On 12 Oct 2026 `HANDOVER.md` listed seven test clients to delete with the Delete client button
  (not re-checked here: that needs the live dashboard).
- **Lead-limit caps.** Paid plans say "unlimited". Caps would be added in `plans.json`; enforcement already reads them.
- **Plan change and websites.** Fixed on 27 Oct 2026: a downgrade now cuts the saved website list to the new plan's
  limit at once (and an hourly pass repairs a list left over from an earlier downgrade). Before that, a downgrade kept
  the list until the client next saved it, so the widget kept working on websites the new plan did not include.
- **Free plan after the trial.** AI wording the questions email and AI reading a lead's replies have no plan check.
  Campaigns and AI proposals are held back.
- **Pricing copy against the code.** Some claims on the Pricing section are not enforced by code (for example, premium
  models on Business and Enterprise). `HANDOVER.md` section 11, item 11, lists them.
- **Chat limits are starting points.** The 10-message limit is a judgement, not a research figure. Review it after about
  100 real chats.

Found while writing and checking these docs, 17 Oct 2026 (not changed):

- **chatbot-api does not start under `wrangler dev`.** The local runtime stops with "Incorrect type for map entry
  'SALES_DEFAULT_MODEL': the provided value is not of type 'function or ExportedHandler'". `src/index.ts` exports string
  constants next to the worker's handlers. Deploys are not affected. Until the code changes, chatbot-api is checked
  with its tests only. See [Run locally](how-to/run-locally.md).
- **crm-api's migration scripts fail.** Both `migrate:*` scripts in `bytes-website/crm-api-worker/package.json` name
  `crm-database` and leave out `--config wrangler.toml`. No config in the repo has a database of that name, so Wrangler
  stops with "Couldn't find a D1 DB with the name or binding 'crm-database'" and changes nothing. The working command is
  `npx wrangler d1 migrations apply chatbot-db --local --config wrangler.toml` (checked locally).
- **The webhooks are signed.** chatbot-api calls crm-api's `/api/webhooks/new-lead`, `/api/webhooks/returning`,
  `/api/webhooks/ai-trouble` and `/api/webhooks/domain-unlisted` with a shared secret: the body and a timestamp are signed
  together (HMAC-SHA256) and the signature travels in `X-Bytes-Signature` and `X-Bytes-Timestamp`. crm-api refuses a call with no valid signature.
  The secret is `WEBHOOK_SECRET`, set in both workers with `npx wrangler secret put WEBHOOK_SECRET`. Until it is set in
  both, crm-api answers unsigned calls and says so in the log.
  - crm-api also limits what the webhooks do: `new-lead` acts only on a lead that is under 10 minutes old and not yet
    processed, `returning` only on a lead and a chat of the same client, with a message from the last 10 minutes, and
    `domain-unlisted` only for a website that is not on the bot's list.
- **Unused CSS.** `bytes-website/style.css` still has old `.cookie-banner` rules that nothing uses.
- **Older analytics labels.** Rows saved before the share change keep the old source names ("Whatsapp", "Qr",
  "Native_share"). New rows use the current names.
