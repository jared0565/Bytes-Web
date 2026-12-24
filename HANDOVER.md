# BytesFX — Project Handover

Last updated: 5 Nov 2026. Read the current restart checkpoint first, together with `AGENTS.md`, `CLAUDE.md`,
`GRAPHITE.md` and `ARAMID.md`. The older system reference below is historical, not the current feature status.

## Restart checkpoint: project showcase planning

- **Current branch:** `docs/project-showcase-plan`. Verified planning commit `1df5a507982be2d7fdf93d5a59f85bbd40232a1f`
  is committed and pushed to the matching origin branch. Resolve the latest restart-document commit with `git log -1`.
- **Application baseline:** `52ad87af2f1745b2b7f2003813c6cabafde775d8`. No application source was changed by this planning work.
- **Completed:** PS00. The design, 11-task implementation list, live status and README recovery links are versioned.
  Four planning documents and 19 internal links were checked. The staged secret scan and normal commit/push gates passed;
  root JavaScript/npm gates are not selected for this repo's subdirectory layout, and no new application-test pass is claimed.
- **Start here:** [current status](docs/superpowers/plans/project-showcase-status.md), then the
  [task list](docs/superpowers/plans/2026-11-05-project-showcase.md) and
  [design](docs/superpowers/specs/2026-11-05-project-showcase-design.md).
- **First unfinished task:** PS01, verify the actual BytesFX product screens, pipeline stage names and plan availability,
  then establish the build baseline in an isolated implementation checkout. Follow the task's Graphite-first procedure.
- **Authorization:** the user asked for design, a resumable task list and this restart handover. Application implementation
  has not started; do not infer permission to merge/deploy from the earlier, separately completed Pivot-Parlor release.
  A later instruction to implement the plan can authorize the next phase. Preserve any authorization then granted.
- **Owner correction:** Bytes-Web itself connects chat, captured leads and sales pipelines. Lead the page with its own
  chat -> verified lead -> pipeline -> reviewed proposal/follow-up -> Won/Lost workflow, using clearly labelled sample data.
  The separate BytesCRM is optional supporting work, not a capability missing from Bytes-Web and not a blocker.
- **External examples:** initially Pivot Parlor, Active Paw/PawScout as one project, and BytesAI Learning. Cafe and File
  Converter support the broader portfolio. Known domains, evidence limits and pending CRM claim verification are in the status/design.
- **Runtime:** no owned preview server or browser is running; showcase implementation visual passes used: 0 of 2.
- **Preserve:** existing owner untracked agent configuration, browser artifacts and output files. Do not clean/reset the
  checkout or use `git add .`/`git add -A`. Inspect branch, HEAD, status and owned diffs before proceeding.
- **Safety:** local website previews can call production APIs. Install mocks/abort rules before interaction; no real chats,
  leads, emails, bookings, payments, supplier imports or settings writes are authorized for verification.
- **Recovery:** read `aramid handover show`; a NOT VERIFIED handover requires the owner. The signed local handover supplements
  the versioned task/status files. Verify artifacts and exit codes before trusting a completed checkbox.

## Earlier system reference

The reference below was last updated on 3 Nov 2026 and described work merged into `main` at that time. Use the current
checkpoint above for the project-showcase task; do not treat the older snapshot as a pending implementation instruction.

---

## 1. What this is

BytesFX (Bytes Enterprises Ltd) is an agency website plus a small SaaS product:

- **Website** (`web.bytesfx.com`): agency homepage with services, process, **Pricing** and contact form, and a chat widget.
- **Chatbot product**: businesses sign up (onboarding), get a chat widget for their website that captures leads, and
  manage everything in a **dashboard** (leads, conversations, proposals, analytics, settings).
- **Sales follow-up engine** (CRM): verified leads are emailed questions, their replies come back by email, AI drafts
  a proposal, and a person reviews and sends it. Won/Lost tracking and analytics.

| URL | What |
|---|---|
| https://web.bytesfx.com/ | Website (Vite build of `bytes-website/`) |
| https://web.bytesfx.com/dashboard/ | Dashboard (admins and clients) |
| https://web.bytesfx.com/onboarding/ | Self-serve signup and 7-day trial |
| https://web.bytesfx.com/plans.json | The shared plan list (see §6) |
| https://crm-api.bmorris0565.workers.dev | CRM API worker (`crm-api`) |
| https://ai.bytesfx.com | Chatbot API worker (`chatbot-api`) |
| https://github.com/jared0565/Bytes-Web | Repo (deploys on every push to `main`) |

Admins (env `ADMIN_EMAILS`): fbmacagba@gmail.com, fbm2k11@gmail.com, jared0565@gmail.com.
The Bytes website's own bot is client ID **`default`** ("house" client).

---

## 2. Repo layout

```
CLAUDE.md                      Frontend rules (design guardrails, screenshot workflow)
HANDOVER.md                    This file
wrangler.jsonc                 Website worker: static assets from bytes-website/dist
.github/workflows/deploy-worker.yml   CI: deploys chatbot-api → crm-api → website on push to main
chatbot-api/                   Chat worker (TypeScript)
  src/index.ts                 Chat endpoint, bot modes, scripted flow, website gate, LlmService RPC
  src/llm.ts                   Model catalog (prices, premium flag), provider calls (Anthropic/OpenAI/Gemini/OpenRouter)
  test/                        node test/run.mjs (website gate, prompts, scripted flow, chat endpoint)
bytes-website/
  index.html, src/main.js, src/home.css   Homepage SPA incl. Pricing section (built by Vite)
  public/                      Copied as-is to dist (NOT bundled):
    plans.json                 THE plan list (prices, limits, features)
    dashboard/ (index.html, main.js, style.css)   Dashboard (vanilla JS, ~4.2k lines)
    onboarding/                Signup flow
    widget.js                  Chat widget loaded on client sites
    _headers                   Security headers + CSP (no inline scripts anywhere)
    track.js                   Cookieless page-view beacon
  crm-api-worker/              CRM worker (Hono, plain JS)
    src/index.js               ~3.3k lines: auth, leads, sales flow, mail, analytics, admin, crons
    src/auth.js                OAuth providers (Google, Facebook, LinkedIn)
    migrations/                Early D1 schema (later tables are created lazily, see §5)
    data-fixes/                One-off SQL for the live database, run by hand (see §7, Brand name)
    test/                      node test/run.mjs (17 suites, 317 checks on 1 Nov 2026)
research/                      Notes
```

---

## 3. Architecture

```
Visitor's browser ──widget.js──► chatbot-api (ai.bytesfx.com)
                                   │  D1 chat_logs/leads, KV CLIENT_SETTINGS
                                   │  POST /api/webhooks/new-lead, /api/webhooks/domain-unlisted (signed)
                                   ▼
Dashboard/onboarding ───────────► crm-api (crm-api.bmorris0565.workers.dev)
                                   │  D1, KV (OAUTH_TOKENS, CLIENT_SETTINGS), R2 FILES
                                   │  service binding LLM → chatbot-api LlmService (Workers RPC)
                                   │  cron every minute (follow-ups, verification, drip, files cleanup)
Lead's email reply ─► Cloudflare Email Routing (reply@reply.bytesfx.com, subaddressing) ─► crm-api email() handler
```

**Cloudflare resources (account `107ddadecf5d982d0dc11c72affcce79`)**

| Resource | Binding | ID / name |
|---|---|---|
| D1 database | `DB` (both workers) | `chatbot-db`, `83348fa4-873f-4b07-b372-6a6e3b0896b6` |
| KV | `CLIENT_SETTINGS` (both) | `cffce7f12c7248f7935c31f7c591c726` |
| KV | `OAUTH_TOKENS` (crm-api) | `8ad06a763d6745d1bbbbd7fce1f4eb6c` |
| R2 | `FILES` (crm-api) | `bytes-lead-files` (lead attachments) |
| Service binding | `LLM` (crm-api) | `chatbot-api`, entrypoint `LlmService` |
| Rate limiters | `CHAT_LIMITER`, `CLIENT_LIMITER` (chatbot-api) | see chatbot-api/wrangler.jsonc |

**CI** (`deploy-worker.yml`): chatbot-api deploys first because crm-api binds to it. Secret `CLOUDFLARE_API_TOKEN` is
in GitHub. All three steps install Wrangler 4.149.0, which needs Node 22 or newer on the runner.
- The crm-api step runs `deploy --config wrangler.toml`. Without the flag, Wrangler 4 uses the `wrangler.jsonc` in the
  repo root and deploys the website in crm-api's place.
- Keep the plans.json import in crm-api as a plain `import x from '../../public/plans.json'`, without
  `with { type: 'json' }`: the test runner rewrites that exact line.

---

## 4. Secrets and config (names only, set with `npx wrangler secret put NAME` in that worker's folder)

**crm-api** (`bytes-website/crm-api-worker`)

Add `--config wrangler.toml` to Wrangler commands in this folder (`npx wrangler secret put NAME --config wrangler.toml`).
Without it, Wrangler (seen on 4.72) uses the website's `wrangler.jsonc` from the repo root, and the command acts on the
website worker instead.

| Secret | Purpose |
|---|---|
| `JWT_SECRET`, `OAUTH_STATE_SECRET` | Sessions and OAuth state signing |
| `ADMIN_SECRET` | Admin key login (plus TOTP 2FA in KV `totp:secret`) |
| `GOOGLE_CLIENT_ID/SECRET`, `FACEBOOK_CLIENT_ID/SECRET`, `LINKEDIN_CLIENT_ID/SECRET` | Social sign-in |
| `GEMINI_API_KEY` | Fallback when the `LLM` binding is unavailable |
| `RESEND_API_KEY`, `WEBSITE_MAIL_FROM`, `WEBSITE_MAIL_NAME` | Bytes website email sender (a sender saved in Settings takes priority) |
| `WEBHOOK_SECRET` | **Set the same value in chatbot-api.** Checks the signature on the calls chatbot-api makes to the webhook routes |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Sandbox keys only. Payment through Stripe (`docs/how-to/set-up-stripe.md`) |

Vars in `wrangler.toml`: `ALLOWED_ORIGINS`, `AUTH_REDIRECT_URL`, `FRONTEND_*_URL`, `REPLY_DOMAIN=reply.bytesfx.com`,
`ADMIN_EMAILS`, `PAYMENTS` (`test`), `STRIPE_TEST_CLIENTS`.
- `ALLOWED_ORIGINS` includes `http://localhost:5173` and `http://localhost:3000` so a dev server can reach crm-api.
  Since 27 Oct 2026 the **session cookie is ignored for a local origin** (only the JWT in the `Authorization` header
  counts there), so a page served by any local process cannot act as the signed-in owner. The dashboard still works
  locally: it sends the header token too.

**chatbot-api**

| Secret | Purpose |
|---|---|
| `GEMINI_API_KEY` | Required (default model and lead extraction) |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` | Optional providers; models without a key show "(no API key)" |
| `ADMIN_API_KEY` | Keys the scrambled visitor id used for the per-visitor chat limits. It must stay set: without it every chat gets a 503, because an id made with a fixed key could be matched back to an IP address. Changing it only resets that day's counts |
| `WEBHOOK_SECRET` | **Set the same value in crm-api.** Signs the calls chatbot-api makes to crm-api's webhook routes (the body and a timestamp, HMAC-SHA256). crm-api refuses a call with no valid signature. Until it is set in both workers, crm-api answers unsigned calls and says so in the log |

Per-client email senders (Resend, SendGrid or Mailgun) are saved by each client in the dashboard, in KV `mail:<clientId>`.

---

## 5. Data

**D1 tables:**
- `leads`, `chat_logs`, `email_sequences`, `crm_settings` (plan, trial dates, campaign mode, auto-approve)
- `users`, `roles`, `automations`, `email_templates`
- `page_views`
- `lead_messages` (the email thread, plus scheduled tasks as `direction='task'`)
- `lead_files`

Lazy schema: `ensureSales()` and `ensurePageViews()` in crm-api create these tables and columns on first use. They are
not in `migrations/`:
- tables `lead_messages`, `lead_files`, `page_views`
- `leads` columns `thread_token`, `brief`, `replied_at`, `last_reply_at`, `outcome`, `deal_value`, `lost_reason`,
  `closed_at`, `unsubscribed`, `proposal`, `session_id`

chatbot-api's `ensureSchema()` does the same for `chat_logs` columns `session_id`, `flag` (the AI's label for the
message) and `visitor` (the scrambled visitor id; crm-api's `/api/logs` leaves it out of what it returns).

**KV keys:**

| Key | Namespace | Holds |
|---|---|---|
| `client:<id>` | CLIENT_SETTINGS | Bot config: companyName, mode, systemPrompt, llmModel, llmEffort, services, allowedDomains, showBranding, widget*, askQuestions, bookingUrl, alertEmail, draftModel, readModel |
| `mail:<id>` | OAUTH_TOKENS | Client email sender |
| `email_client:<email>` | OAUTH_TOKENS | Owner email → clientId |
| `migr:bot-modes-v1` | OAUTH_TOKENS | One-time mode migration flag |
| `unlisted:<id>:<domain>` | OAUTH_TOKENS | "Used on a website that is not on your list" alert sent |
| `unlisted:<id>:sent` | OAUTH_TOKENS | 7-day cooldown, so the owner gets at most one such email a week |

Other OAUTH_TOKENS keys are session and login state: `device:*`, `totp:*`, `setup:*`, `exchange:*`, `pending_2fa:*`.

---

## 6. Plans, bot modes and limits

**`bytes-website/public/plans.json` is the single source of truth.** Change prices and limits there only. It is read by:
- crm-api (bundled)
- chatbot-api (bundled, message caps)
- the website Pricing section (imported by Vite)
- dashboard and onboarding (`fetch('/plans.json')`)

| Plan | Price | Bot mode | Websites | Leads | AI follow-ups | Hide badge | White label |
|---|---|---|---|---|---|---|---|
| Free | $0 | Scripted | 1 | 10/day, 50 total | – | – | – |
| Starter | $29/mo | AI | 3 | unlimited | ✓ | – | – |
| Pro | $79/mo | AI | 10 | unlimited | ✓ | ✓ | – |
| Business | $149/mo | AI Plus | 25 | unlimited | ✓ | ✓ | ✓ |
| Enterprise | custom | AI Plus | 50 | unlimited | ✓ | ✓ | ✓ |

50 is the most websites a plan can offer: a saved list is cut to 50 on every plan (`POST /api/installations` and the
admin's `/api/config`). `"domains": -1` still means "no plan limit" in the code, but the list would still stop at 50,
so no plan uses it.

**Bot modes:**

| Mode | Messages/day | Notes |
|---|---|---|
| `scripted` | 400 | Guided questions built from the client's Services list |
| `ai` | 2,000 | |
| `ai_plus` | 5,000 | Allows premium models (output price > $15 per 1M tokens) |

Old mode names map over: free/standard → scripted, pro → ai, elite → ai_plus.

**Chat limits** are the same on every plan. The first four are in plans.json under `chat`:

| Limit | Value | Notes |
|---|---|---|
| Messages per chat | 10 | Later messages get a fixed reply with no AI call. A first email typed then is still saved as a lead |
| Characters per message | 500 | Both chat boxes stop typing there and show a count; the server refuses longer messages |
| Messages per visitor per day, per bot | 30 | The visitor is a keyed hash of their network that changes daily (`chat_logs.visitor`) |
| New leads per visitor per hour, per bot | 3 | Each new lead sends a confirmation email. A lead over the limit is not saved |
| Messages per visitor per minute, per bot | 8 | `CHAT_LIMITER` in `chatbot-api/wrangler.jsonc`, not plans.json |

A visitor's network is their IPv4 address, or the first half (/64) of an IPv6 address (`netOf`). All three per-visitor
limits count it, so changing address inside one IPv6 network does not reset them.

Fixed replies (over a limit, chat closed, AI unavailable) are not written to `chat_logs`, so they do not count against
the daily allowance. The one exception is a first email typed after the chat limit: that message is logged.

**Chat ids:** the server makes each chat's id and the browser keeps it in the tab. An id the browser sends is used only
when this chatbot has saved messages under it in the last 6 hours. Any other id (made up, another chatbot's, idle too
long) is replaced with a new one. Whoever holds a live id can still continue that chat: it is not tied to the
visitor's network, on purpose, so a phone that changes network keeps its chat.

**Rules** (crm-api `entitlements()`, `modesForPlan()`, `syncBotMode()`):
- **Trial:** 7 days, only meaningful on the Free plan. A trial gives AI replies and AI follow-ups on Free limits
  (1 website, badge on). A paid plan always gets its own entitlements, even during a trial.
- **Admin-only settings:** bot mode, AI model, effort and the sales email models are set by admins only, in Manage
  Clients. Clients see them read-only and their saves never change them.
- **Plan changes:** the bot moves to the new plan's top mode. Downgrades force the badge on, strip white-label fields
  and cut the saved website list to the new plan's limit (the first websites are kept). The list is also cut when an
  admin saves a client's websites, and an hourly pass (at :07, with the other hourly jobs) cuts any list left over
  from an earlier downgrade.
- **Plan changes are manual** while payments are off (built, see `docs/how-to/set-up-stripe.md`). Admins change plans in Manage Clients. "Choose
  <plan>" on the Pricing section pre-fills the contact form.

---

## 7. Features (where to look)

**Website** (`bytes-website/src/main.js`):
- Homepage sections and the site's own chat box (markup in `index.html`). `public/widget.js` is the separate
  embeddable widget for clients' sites: a change to one usually belongs in both.
- Chatbot pricing lives on the AI chatbot page, `/ai-chatbot/` (`bytes-website/ai-chatbot/index.html`), plain HTML whose
  plans, questions and structured data the build writes in from plans.json (`vite.config.js`; checked by
  `scripts/check-chatbot-page.mjs`). `?upgrade=<plan>&client=<id>` highlights a plan; the homepage forwards old
  `?upgrade=`/`#pricing` links there. A paid plan's button fills the homepage contact form (`/?plan=<id>#contact`).
- Contact form posts to `POST /api/public/website-lead`.
- **Cookie banner** (`public/consent.js`, loaded by the homepage, the legal pages and onboarding): since 17 Oct 2026
  it does not open on a first visit (`ASK = false`), because no tag on the site sets cookies: the CSP in `_headers`
  runs only the site's own scripts, and the visit statistics are cookieless. The footer's Cookie Settings link opens
  it. Before adding Google Analytics, Google Ads or a pixel, set `ASK = true` and bump `VERSION` so everyone is asked,
  and update the cookie policy, privacy policy (section 8) and data-deletion page: since 17 Oct 2026 they say the site
  sets no analytics or marketing cookies and shows no banner.
  - Since 27 Oct 2026 the choice is kept in `localStorage`, and the copy in a cookie is only read when browser
    storage is blocked. A cookie planted by another site grants nothing. On https the cookie is `__Host-`-prefixed.
  - The build enforces it: `bytes-website/scripts/check-consent.mjs` fails when a third-party script could run while
    `ASK` is false, and `scripts/test-consent.mjs` checks the rules. Both run in `npm run build`.
- **Link previews and the Share button** (`public/share.js`): the homepage, the legal pages and onboarding each have
  their own `og:` and `twitter:` tags. Images: `public/og-home-2.jpg` (homepage and legal pages, since 27 Oct 2026; the
  older `public/og-home.jpg` is kept for posts that already show it) and `public/og-trial.jpg`
  (onboarding), 1200x630 JPEG of about 80 KB, made from `bytes-website/og-src/` (not deployed; how to remake them is at
  the top of `og-src/home.html`).
  - X shows only the image, no title or description, so the offer is in the picture. LinkedIn and Facebook share
    links take only the address, so their text comes from `og:title` and `og:description`.
  - A changed image needs a new filename: platforms keep previews by address. `og-image.png` stays for posts that
    already show it.
  - The legal pages' Share button shares the homepage (`data-share-path="/"` on `<html>`).
  - Shared and copied links carry `utm_source=<target>`; crm-api's `UTM_NAMES` gives each a name in Analytics.
    `track.js` takes the `utm_*` tags out of the address bar once the visit is counted.
  - What each platform shows is proven only by its own tool on the live site: Facebook's Sharing Debugger and
    LinkedIn's Post Inspector.

**Chat widget and chatbot-api:**
- **Website gate (`siteGate`):**
  - A bot answers only on its saved websites, plus web.bytesfx.com for previews.
  - The Bytes bot (`default`) answers on web.bytesfx.com and nowhere else.
  - A client bot with an empty list answers nowhere: nothing is saved automatically, so a site that reached the bot
    first cannot claim it. The owner is told once, via `/api/webhooks/domain-unlisted`, and adds the website
    themselves. Only bots set up before onboarding required a website have an empty list.
  - Onboarding now requires a website.
- **Question order:** need, then name and email in one question, then timeline, then budget. The email is
  asked for twice at most. Design and evidence: "Chatbot Conversion Design"
  (https://claude.ai/code/artifact/dc745756-cf9a-4083-99c7-3dc8d084490c).
  - This order is followed by scripted bots, the Bytes bot, and an AI bot with no prompt of its own (`clientDefaultParts`).
  - An AI bot with its own prompt (40 characters or more once lines with unfilled `[blanks]` are dropped) follows that
    prompt. The prompt written at sign-up (`starterPrompt` in `public/onboarding/main.js`) asks for name and email
    only, so a bot left on it does not ask for timeline or budget.
- **Service choices:** when a chat opens, both chat boxes (the site's own in `src/main.js`, and `widget.js`) show
  the bot's Services as buttons under a one-line greeting ("Hi! How can we help?"), then a quieter button that puts
  the cursor in the text box: "Other / not sure" on the Bytes site, "Something else" in the client widget.
  - The list comes from `/public/config` (`services`: 8 at most, 60 characters each). The Bytes bot falls back to
    Website development, Website Upgrading, Application development, Chatbot solutions (`HOUSE_SERVICES`) when none are
    saved: the contact form's names and order, so chat and form leads record the same service. A bot with no services keeps the
    old greeting and shows no buttons, and so does the site chat when the settings can't be read.
  - A tap sends the service name as an ordinary first message, so it counts toward the 10 per chat and 30 per day.
    Script bots match it exactly (`matchService`) and go straight to name and email. AI bots are told which choices
    the chat box shows (the `CHOICES` part of the prompt), so they don't ask what the visitor needs again.
  - The buttons show only for a new chat (no session id stored in the tab) and go the moment a message is sent,
    tapped or typed. Later in a chat a tap would be read as the answer to a different question.
- **Chat on phones:** both chats fill the screen: the widget at 480px wide and under, the site chat at 768px and
  under. Neither shows its launcher while open, or it would sit on the send button; the × closes the chat.
  - Wider than that, the site chat is 560px tall (capped at the screen height less 150px) so the greeting and all
    five choices fit without scrolling; under about 770px tall it covers the right end of the site header while open.
  - The widget's × has a 44px tap area and sets every property itself, so a client site's own `button` styles cannot
    change it. The widget's send button and launcher are not protected that way yet.
  - The site chat is styled by two stylesheets that are both loaded: `bytes-website/style.css` (linked from
    index.html; it holds the phone rules) and `bytes-website/src/style.css` (imported by main.js). A limit set in
    one can undo a rule in the other, so check both.
- **Keyboard on phones:** where the keyboard is on screen (`(pointer: coarse)`: phones and tablets), neither chat
  selects its text box when it opens, so the keyboard stays down and the greeting and choices have the screen.
  - The text box is selected when the visitor taps it or the last button, and again after the reply to a message
    they typed. Not after a tapped choice: the keyboard would come up over the reply. With a mouse it is selected on
    opening and after every reply, as before. Closing the chat lets go of the text box, so the keyboard goes too.
  - While the keyboard is up, the full-screen chat is sized to the part of the screen still in view (`fitToView`
    in `src/main.js` and in `widget.js`). A phone browser does not make the page shorter for the keyboard; it
    scrolls the text box into view, which pushed the header, greeting and choices off the top. `fitToView` copies
    `visualViewport.height` and `offsetTop` into two CSS values that only the phone rules read (`--chat-top` and
    `--chat-height` on the site, `--bfx-chat-top` and `--bfx-chat-height` in the widget). They are dropped when
    the chat closes and while the page is pinch-zoomed, which also changes `visualViewport`.
  - Both text boxes are 16px on touch devices. An iPhone zooms the page in when a smaller text box is tapped. The
    site's phone rule already asked for 1rem, but `src/style.css` set 0.95rem after it and won.
  - A desktop browser has no on-screen keyboard, so none of this shows there. It was checked with touch emulation
    and a stand-in for `visualViewport` whose height the test set. The proof is a real phone.
  - On a phone the site hides its chat (`opacity: 0`) while the cookie banner is up (`public/consent.js`, 560px and
    under). A local check has to answer the banner first, or it measures a chat nobody can see.
- **Site menu on phones:** the burger menu covers the screen and closes when one of its links is tapped (the
  listener is in the mobile-menu code in `src/main.js`). Links to a section scroll there without changing the page
  address (`initSmoothScroll`), so nothing that waits for the address to change will run after a tap on one.
- **Greetings in emails:** every email to a lead opens with their first name (`firstName` in crm-api), and so does
  `{name}` in a follow-up template. The chat saves a lead who gave no name as "Visitor"; that is a label for the
  dashboard, which the chat later replaces with a real name. `knownName` treats it, and an empty name, as no name:
  emails say "Hi there,", the AI is told the name is not given, and the owner's alerts use the email address.
  Follow-ups written before 2026-10-12 and not yet sent keep the greeting they were written with.
- **Helping a lead find our emails:** on 2026-10-12 the questions email landed in Gmail's Promotions tab in a live
  test. Which tab a mailbox picks is its own decision; these are the parts the code controls:
  - The confirmation email ("Please confirm your email") and the lead's thread ("Your enquiry with <business>") are
    two separate conversations on purpose: the owner wants the confirmation subject to say what it is, and Gmail
    only joins emails that share a subject.
  - The three places that tell a visitor one of these two emails has just been sent also say to look in
    Promotions or Spam: the chat's confirmation sentences (`CONFIRM` in chatbot-api, the same words for a new
    address and a known one), the website form's thank-you message (`src/main.js`), and the page shown after
    confirming (`confirmedNext` in crm-api), which shows the questions email as it will appear in the inbox: the
    sender's name (`senderName`, the one `sendMail` writes) and the title (`threadTitle`, the one `sendThreadEmail`
    uses). The chat's other lines only say the team will reply by email, and carry no hint.
  - A live test on 2026-10-12 after these changes: both emails landed in Gmail's Primary tab. That mailbox had
    had mail from this sender before (a `+tag` address is the same mailbox), so it does not show the changes
    helped. A clean answer needs a Gmail mailbox that has never had mail from the sender.
  - The screen after confirming promises only what will happen. A lead already closed as Won or
    Lost sees just "Email confirmed" and the welcome line, with no booking link (nothing is sent and nobody is alerted).
    An unsubscribed lead, or a business with questions switched off, sees "Our team will be in touch shortly.",
    and the owner's alert for an unsubscribed lead says why no questions went out. One limit stays: the page shows
    before the email goes out (writing it can take a few seconds), so a send that then fails still leaves "We've
    just emailed you" on the page. The failed send shows on the lead's thread in the dashboard ("not sent:" and
    the reason). The alert email uses the same sender, so it arrives only if that sender can send at all.
  - The questions email carries no unsubscribe link or `List-Unsubscribe` header (`optOut: false`): it answers the
    enquiry the lead has just confirmed, and the link and header are what a mailbox reads as bulk mail. Every later
    automatic email keeps both, and an unsubscribed lead is still sent nothing automatic.
- **Screens a lead reaches from an email link** (crm-api, `verifyPage` and `PAGE_CSS`): confirm, confirmed, a
  link that cannot be used, an error, and the two unsubscribe screens share one frame.
  - The look is the website's own: its colours and fonts copied from `bytes-website/src/home.css` (dark ink page,
    amber button, mint tick, Bricolage Grotesque and Geist from Google Fonts, with system fonts behind them). The
    styles sit in a style block in the page, not Tailwind: the worker serves the page whole. A change to the
    site's palette has to be copied here by hand.
  - They serve every client's leads. The business's name stands at the top as text; there is no BytesFX logo and
    no per-client colour.
  - No script runs on them. Opening a link only shows a button and the POST acts, because email scanners open
    every link. A second press, or the Back button, lands on "Link already used", which says a lead who has
    confirmed is all set (a used token is erased, so used and never-existed cannot be told apart).
  - These routes catch their own errors and show the "Something went wrong" screen. Elsewhere the API answers an
    error in JSON (`app.onError`), which a lead should never see.
  - To look at them locally, wrap the worker's `fetch` from the test build in a small Node `http` server with the
    mocked database and settings from `test/pages.mjs`. Stop it before running the tests: on Windows it holds
    `test/.build` open and the runner cannot clear it.
- **Brand name:** the product is BytesFX in everything a client sees: emails, the widget badge, the dashboard,
  onboarding, the login setup page and authenticator apps. The old name, BytesAI, was replaced on 2026-10-11.
  - Emails name the business from the bot's saved Company name (`companyNameFor`). Only the Bytes bot with none
    saved falls back to "BytesFX". A sender with no name saved also goes out as "BytesFX".
  - The crm-api `brand` suite fails if the old name appears anywhere under `chatbot-api/` or `bytes-website/`,
    including split across tags, as the dashboard and onboarding logos were (`Bytes</span><span>AI`).
    Two places are allowed: the chat worker's repair of badge links saved under `web.bytesai.com`, and the
    data fix below.
  - Stored email text is not changed by a deploy. `crm-api-worker/data-fixes/2026-10-11-bytesfx-name.sql`
    updates the stored follow-up template and the Bytes emails and proposals not sent yet. It is run by hand
    with the owner's OK, from `bytes-website/crm-api-worker`:
    `npx wrangler d1 execute chatbot-db --remote --config wrangler.toml --file data-fixes/2026-10-11-bytesfx-name.sql`.
    It was run on the live database on 2026-10-11 and changed nothing: a count straight after found no stored
    template, unsent email or proposal with the old name. The first try failed with "Authentication error
    [code: 10000]" on the upload step; `npx wrangler login` again fixed it.
  - Saved settings are edited in the dashboard, not here: the Company name, the bot's prompt and the sender name.
  - The chat's session key in the tab is `bytesfx_chat_<clientId>`.
- **Prompts:**
  - The Bytes prompt (`HOUSE_ABOUT`, `HOUSE_STEPS`, `HOUSE_FACTS`, `HOUSE_RULES`) is used only for `default`. Its
    plan prices and trial length are filled in from plans.json.
  - Client bots without a usable prompt get `clientDefaultPrompt()`, built from company name, services and booking link.
  - Prompt lines with unfilled `[blanks]` are dropped.
  - Every AI bot, clients' own prompts included, also gets the security rules, the topic rules and a `THIS TURN`
    block (message number, whether an email was given, and the confirmation sentence to say when the email arrives).
    The sentence is given word for word and later messages say not to repeat it or take it back: in a live test the
    bot, left to its own words, withdrew its confirmation one message later.
  - The leak guard (`leaksPrompt`) covers the instructions only, so a reply can quote prices and links.
- **Off-topic and spam:** the AI starts each reply with a hidden label, `[business]`, `[offtopic]` or `[spam]`. The
  code removes it and stores it in `chat_logs.flag`. Spam closes the chat at once, and so does a second off-topic
  message. No label counts as business. Without AI: a message with no letters or numbers, or with 3 or more links,
  gets a nudge; the same long message twice gets the same reply back.
- **Lead capture:** the lead is saved on the message that carries the email, never from spam and never for a
  placeholder address (test@test.com). No second lead for the same email on the same bot within 30 days.
  - AI bots: gemini-2.5-flash-lite reads the chat for name, need, budget and timeline, and reads it once more two
    messages later to update the lead.
  - Script bots: the script updates the lead as timeline and budget arrive.
  - An update never replaces a known value with an empty one, and never changes the email.
  - Nothing a visitor can see depends on the `leads` table: not the reply, not how long it takes, not the
    `THIS TURN` block. Otherwise a reply would show whether an email address is already a lead of that business.
    So every visitor who gives an email gets the same confirmation sentence ("...unless you've already had one"),
    the lead is saved after the reply has gone (`keepLead`, in `ctx.waitUntil`), and one SQL statement checks and
    saves it. The reply no longer returns `leadData`.
  - Known limit: a visitor over the hourly lead limit is told the same as everyone else, but that lead is not saved.
- **Scripted bot (`scriptedTurn`):** works out where a chat is by replaying the visitor's messages from `chat_logs`.
  It cannot answer questions and says so.
- **Where the chat sends people:** the contact form (`#contact`) on the Bytes website; a client's booking link, or
  "the contact form on this website" when the client has none. LinkedIn is offered only when a visitor asks for a
  person.

**Leads board** (dashboard → Leads):
- Kanban: Inbox / Priority / Opportunity / Campaigns / Closed.
- Filters, CSV export, lead drawer.

**Close-the-sale flow** (crm-api sales section; `startCloseFlow`, `handleInboundEmail`, `handleSalesCron`):
1. The lead verifies their email. They get a **questions email** in a thread (5 questions, the 5th optional:
   examples/references). The reply-to is `reply+<token>@reply.bytesfx.com`. A reminder goes out after 2 days.
2. **Replies** arrive through Email Routing and are stored as evidence. Attachments are saved to R2:
   - Images, PDF and Office files only; 10 MB per file and 25 MB per lead.
   - Anything else is skipped, and the lead is asked for a Drive/Dropbox link.
3. **Brief:** an AI reads need, goals, budget, timeline, references and links. Anything missing is asked for **once**;
   with no answer after 3 days, the proposal is drafted with `[blanks]`.
4. **Proposal:** AI-drafted for every lead who replies, and **never sent automatically**.
   - The owner edits it in the drawer; Send is blocked while `[blanks]` remain.
   - Once sent: the lead moves to Opportunity, gets up to three follow-ups if they stay quiet (days 3, 7 and 12), and
     a "yes" reply is flagged.
5. **Won/Lost** records an amount or reason. Analytics shows reply rate, win rate, revenue won and time to close.
6. **Stop rules:** follow-ups stop on reply, Won/Lost or unsubscribe (link plus `List-Unsubscribe` header, on every
   automatic email after the questions email).

- **Follow-ups that are not AI-written** (`generateRuleSequence`, copy in `crm-api-worker/src/frameworks.js`): three
  short built-in emails in the business's name, mentioning the service the lead asked about, on days 1, 3 and 6. They
  are used when the campaign mode is not AI, and when the AI write fails.
  - The Bytes site can store its own instead: a row in `email_templates` named "Standard Web Design Sequence" under
    client `default` or `agency_demo`. It is optional. A template under any other client is never used for Bytes.
  - The live database had no such row on 2026-10-11 (counted, not read), so Bytes leads get the built-in emails.
    It was never there, and the reason is now known: the deploy workflow (`.github/workflows/deploy-worker.yml`)
    is the only one and has no D1 migration step, so `migrations/0001_init.sql` — which does seed a
    `Standard Web Design Sequence` template under `agency_demo` — is a local-only file and never reached
    production. `email_templates` was still empty when the database was reset on 2 Nov 2026, and that
    reset kept the table.

- **Framework campaigns** (1 Nov 2026, `crm-api-worker/src/frameworks.js`; details in the knowledge base, section 7):
  - **Proof and offers** in the sales settings, saved by any role: work you can point to, how you work, what you commit
    to, a free first step, and a reason to act now with a required end date. Code inserts them word for word; they never
    go into an AI prompt or `/public/config`. An empty box skips its part. Square brackets are refused in the
    proof, "how you work" and commitments (in a proposal they mark blanks that block Send).
  - **Campaign:** email 1 the problem, email 2 before and after (P.S. first proof item), email 3 how we'd do it
    (P.S. free first step). Days 1, 3 and 6.
  - **Proposal:** a "Why this works for you" section, then "How we work", "Work you can see" and "What you can count
    on" before "Next step" when saved.
  - **After a sent proposal:** day 3 did you receive it (plus proof), day 7 the reason to act now (only while it runs),
    day 12 the last email (plus commitments). Handled before the cron's `replied_at` check.

- **Owner alerts** go to the alerts email (Settings → Sales follow-up).
- **Models:** drafting and reading models are admin-set; default GPT-6 Luna, falling back to Gemini 2.5 Flash.
- **Conversation view:** the drawer shows the full thread and files; it can be downloaded as text or printed to PDF.

**Analytics:** chat, lead and visitor stats (cookieless `track.js`), sales results. A page view is counted only from an
https address in crm-api's `ALLOWED_ORIGINS`. Its reply is the one crm-api reply marked `cross-origin`: with the usual
`same-origin` the browser blocks it and logs a failed request on every page, although the view is already saved.

**Settings** (admin, the Bytes website):
- Bot behaviour and mode
- Services
- Sales follow-up
- Website email sender
- Status bar (reply tracking and file storage, with a warning at 8 GB)

**Manage Clients** (admin):
- Plan and trial
- Bot mode, model and effort
- Services, chatbot settings
- Test lead
- **Delete client** (typed confirmation; removes D1 rows, R2 files and KV keys)

**Client Chatbot page:**
- Install code and websites
- Behaviour (read-only mode, model and effort)
- Services
- Campaigns and sales follow-up
- Email sender

**Crons** (crm-api, every minute):
- Verification emails
- Drip sequences
- Sales tasks (reminders, checkpoints, details timeouts, the three follow-ups after a proposal)
- Trial expiry (Free → scripted)

Hourly at :07:
- Page-view retention
- Lead-file cleanup (90 days after Lost or after 90 quiet days; Won keeps them)
- Mode migration (one-time)

---

## 8. External setup already done

- **Email Routing** for `reply.bytesfx.com`:
  - Subdomain added with MX records.
  - **Subaddressing on**.
  - Rule `reply@reply.bytesfx.com` → Worker `crm-api`.
  - Settings → status bar shows "Reply tracking on".
- **R2** bucket `bytes-lead-files` created.
- **Resend** key set for the website sender.
- Production data was reset on 10 Oct 2026: the test leads and chat logs were deleted.
- Setup guide artifact (deploy steps, keys, Resend, Email Routing): https://claude.ai/artifact/DobRk3xrWQUcF73NJ5jkCo

---

## 9. Testing

Requires **Node 22.5+** (uses `node:sqlite`). Run `npm install` first in each worker folder.

```
cd bytes-website/crm-api-worker && node test/run.mjs        # all 17 suites, or: node test/run.mjs flow plans
cd chatbot-api && node test/run.mjs                         # website gate, prompts, scripted flow, chat endpoint
cd chatbot-api && npx tsc --noEmit -p .                     # typecheck
cd bytes-website/crm-api-worker && npx wrangler deploy --dry-run --config wrangler.toml   # bundle check, nothing is deployed
cd bytes-website && npm run build                           # homepage + AI chatbot page, public/, page checks
```

The bundle check should list the DB, KV, R2 and LLM bindings. "No bindings found" means it checked the website worker
instead: without `--config wrangler.toml`, Wrangler (seen on 4.72) uses the `wrangler.jsonc` in the repo root.

**crm-api suites:**

| Suite | Covers |
|---|---|
| `flow` | Close-the-sale |
| `prop` | Proposals |
| `files` | Attachments, completeness |
| `delc` | Delete client |
| `sec` | Security |
| `t` | Auth and onboarding |
| `modes` | Plan-based modes |
| `plans` | Plan limits |
| `site` | Signup website, adoption email |
| `brand` | The BytesFX name in emails and code, the one-off data fix |
| `seq` | Follow-up emails that are not AI-written |
| `frame` | Framework campaigns: Proof and offers, campaign emails, proposal blocks, follow-ups after a proposal |
| `pv` | Page views from the website |
| `greet` | How emails greet a lead, with and without a name |
| `find` | The screen after confirming: names the questions email, promises it only when it is sent; that email has no unsubscribe link |
| `pages` | The screens a lead reaches from an email link: confirm, confirmed, used link, error, unsubscribe |

They run the worker in Node with node:sqlite and mocked KV, R2, mail and LLM, against a scratch copy (`test/.build`,
gitignored).

**UI checks:** follow the screenshot workflow in `CLAUDE.md`. In cloud sessions, the approach was Playwright against
`vite preview` with the crm-api and model-catalog requests mocked.

---

## 10. Working conventions (owner preferences)

- **Short replies:** answer yes/no questions with Yes or No, and keep answers to 1–2 sentences unless asked to
  "explain". Code goes in files or the canvas, not in chat.
- **Approval before risk:** ask before anything destructive or risky, and show a plan before big features.
- **Branch and PR flow:**
  1. Work on a branch, run the tests above, then commit and push.
  2. Ask: "Should I open a PR and merge it?"
  3. Merge with **squash**. Each merge to `main` deploys automatically; check the "Deploy Agency" action.
- **Commit messages:** clear subject plus bullet body. Never put AI model IDs in commits or PRs.
- **Design:** follow `CLAUDE.md` (custom palette, layered shadows, no `transition-all`, hover/focus/active states).
- **CSP:** no inline scripts; Google Fonts only for styles.

---

## 11. Open items and ideas (not built)

1. **Payments:** Stripe is built, with a Plan & billing page in the dashboard, and was tried in a Stripe sandbox in
   December 2026 (`docs/how-to/set-up-stripe.md`). Still to do: live mode and the terms. Nobody can buy yet, so plans are
   admin-set today.
2. **Test clients: nothing left to delete.** (Rewritten 3 Nov 2026; the old list of 7 was stale.)
   - `fb-mac-114dc095`, `fb-mac-23d780b3`: **deleted 2 Nov 2026** with the Delete client button, which
     removed their D1 rows, R2 files and KV keys. The `users` table was untouched (4 admin accounts
     before and after the reset).
   - `test-client-99`, `smoke-test-xyz`, `test_client_03`, `fb-mac-c3a09ec7`: already gone before that.
     None of the four appears anywhere in the 2 Nov 2026 database backup, and Manage Clients listed
     only 3 clients just before the reset.
   - `agency_demo`: **kept on purpose.** It is the admin's demo client and the row the app seeds, so
     the old list was wrong to name it as a delete target.
   - Manage Clients now lists **`agency_demo` only**. It is the union of the `crm_settings` rows, the
     `client:` keys in KV, and every `client_id` in `leads` or `chat_logs`, minus the house client
     `default` (`crm-api-worker/src/index.js`). The house bot has its own Settings page and is not a
     Manage Clients entry.
3. **Lead source reporting:** record chatbot vs web form on each lead, and show a funnel per channel (visitors → leads
   → verified → replied → won). This was proposed, not built.
4. **House bot prompt:** checked on 27 Oct 2026. `client:default` in KV has no `systemPrompt` of its own, so the Bytes
   bot runs the prompt in the code (`HOUSE_ABOUT`, `HOUSE_STEPS`, `HOUSE_FACTS`, `HOUSE_RULES` in chatbot-api). Changing
   that bot's wording needs a deploy; it cannot be edited in the dashboard.
5. **Paid lead limits:** paid plans have no lead caps ("unlimited"). If caps are wanted, add `leadsPerDay`/`contacts`
   in plans.json; enforcement already reads them.
6. **Stale "Waiting 24h+" alert:** the lead drawer shows it even after the lead replied or a proposal exists.
7. **Terms of Service:** has no SaaS plan, trial or refund wording yet.
8. **Old lead migrations:** `migrations/` only has the early schema; newer tables are created lazily (see §5).
9. **Chat, second build** (in the design document linked in §7, not built): a duplicate check on the contact form, an
   opening line that says the bot is an AI assistant, tap-to-answer buttons, a chat funnel in Analytics, and limiting
   the Bytes bot to web.bytesfx.com.
10. **Chat limits are starting points:** the 10-message limit is a judgement, not a research figure. Review it after
    about 100 real chats (the design document says how to read the data).
11. **Pricing section against the code** (checked 12 Oct 2026; the wording was corrected, these were left open):
    - Premium models are refused below AI Plus (`modelIsPremium`), and no test covers the refusal. The plans no longer
      promise them (22 Dec 2026): the default model is the same on every plan, only an admin can choose another, and a
      plan change does not set one.
    - "qualifies leads" on the AI bot: see the question order in §7. A bot left on the sign-up prompt asks for name and
      email only.
    - Free after the trial still gets AI email work: the questions email, the reading of replies and proposal drafts
      have no plan check. Only campaigns are held back (`aiFollowUps`). With auto-send on, template follow-ups go out
      on Free too, although the approve button is refused.
    - A plan change resets the bot's mode, badge, branding and website list. The list is cut to the new plan's limit
      on the change itself, so it is no longer one of the open items (fixed 27 Oct 2026).
    - The dashboard's trial banner names websites and the badge as Free limits, not leads (the Pricing line now does).
    - The site chat's canned replies for when the chat service is down (`getFallbackResponse` in `src/main.js`)
      promise delivery times, case studies and a proposal within 24 hours.
    - A website list longer than 50 is cut without an error.
