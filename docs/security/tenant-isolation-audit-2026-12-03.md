# Tenant isolation audit, 3 December 2026

The question: can one client of the platform see or change another client's data?

**Answer: no route was found that lets a client read or change another client's data.** That is shown two ways: every route was read by hand (below), and a new test suite (`bytes-website/crm-api-worker/test/isolation.mjs`, 62 checks) tries every route as client B against client A's data. With three scoping checks deliberately removed from a copy of the code, the suite failed 23 checks, so it does catch a leak. (22 since 4 Dec: a client session with no client id is now refused before it reaches any route, so removing a route's check no longer changes what it gets.) It now runs with the other suites on every pull request.

## What prompted it

The owner saw the same leads when signed in as `fbmacagba@gmail.com` and as `fbm2k11@gmail.com`. Both addresses are admins (`crm-api-worker/wrangler.toml`, `ADMIN_EMAILS`; the checked-in value, not read from production), and an admin's dashboard is the agency view: it shows every client's leads on purpose (`GET /api/leads`, "Admins see every client's leads"). A client's dashboard shows only its own: the test client made the same day showed "No leads yet". The dashboard keeps one session per browser profile (`localStorage`), so two tabs in one profile always show whichever account signed in last.

## How identity and scope work

- **Session.** A signed JWT (`JWT_SECRET`) carrying `role` (`admin` or `client`) and, for a client, `clientId`. It is set at sign-in from the server's own records (`email_client:<email>`), never from anything the browser sends. `requireAuth` checks the signature and that the session is still the account's live one (`active_session:<userId>`), so a sign-out or a client deletion ends it.
- **Client scope.** Every client route takes the client from the session. Where a route also accepts a client id (`?clientId=` or `body.clientId`), only an admin's is used: `scopedClientId` refuses a client naming another client (403), and `/api/conversations`, `/api/analytics`, `/api/chatbot/status`, `/api/test-lead` and `mailTarget` ignore it for a client.
- **Records by id.** Every route on one lead (`/api/leads/:id/...`, sequences, files) goes through `accessibleLead` or an `AND client_id = ?` condition: another client's lead id answers "not found", the same as an id that does not exist.
- **Admin routes.** Every `/api/admin/*` route, `/api/site-settings`, `/api/analytics/visitors` and the website's mail settings check `role === 'admin'` inside the handler (`requireAuth` alone only checks that someone is signed in).

## Every route

crm-api-worker, 72 routes. "Own" means scoped to the session's client; "admin" means refused to a client.

| Route(s) | Who | Scope |
|---|---|---|
| `GET /api/leads`, `GET /api/logs`, `GET /api/conversations`, `GET /api/analytics`, `GET /api/sales/status` | signed in | admin: all; client: own |
| `PUT /api/leads/:id/stage`, `DELETE /api/leads/:id` | signed in | client: own lead only (404 otherwise) |
| `/api/leads/:id/messages` (GET, POST), `/proposal`, `/outcome`, `/replied`, `/files/:fid` | signed in | `accessibleLead` |
| `POST /api/generate-sequence`, `GET`/`PUT /api/sequences`, `POST /api/sequences/approve` | signed in | `accessibleLead` |
| `GET`/`POST /api/config`, `GET`/`POST /api/crm-settings` | signed in | `scopedClientId` |
| `GET`/`POST /api/installations`, `/api/setup-guide`, `/api/setup-guide/seen`, `GET /api/auth/me` | signed in | own (session) |
| `GET`/`POST /api/mail-settings`, `/test` | signed in | own; `?site=1` admin |
| `GET /api/chatbot/status`, `POST /api/test-lead` | signed in | client: own whatever is asked |
| `GET /api/templates` | signed in | client: own plus the standard ones (house and `agency_demo`), by design |
| `/api/admin/*` (8 routes), `/api/site-settings` (2), `/api/analytics/visitors` | signed in | admin |
| `/api/webhooks/new-lead`, `/api/webhooks/domain-unlisted` | signed webhook (chatbot worker) | client from the database row or a checked id |
| Sign-up, sign-in, sign-out, OAuth, 2FA, the access-key login, grants, exchange (19 routes) | public | single-use random tokens, nonce-bound to the browser; the access key and 2FA codes are rate-limited |
| `/api/verify-email`, `/api/unsubscribe` (GET, POST each) | public | one lead by its random token (UUID / 75-bit) |
| `/api/public/pageview`, `/api/public/website-lead`, `/api/public/site-socials`, `/api/health` | public | the Bytes website only |

chatbot-api: `GET /public/models` (the model catalogue, no client data); `GET /public/config` (the widget's display fields only, never the prompt or the website list, and only for a site on the client's list); the chat `POST` (keyed by the widget's public client id; a conversation's history is read by `client_id` and a random session id together). Its old `/api/*` admin routes are retired (404). The inbound-email handler finds a lead only by its reply token.

## Findings

1. **No cross-client read or write found.** Verified by reading every route and by `isolation.mjs`.
2. **Already known, open in aramid (not new):**
   - `9729628c8148`: the onboarding page's "email me a link" tells anyone whether an address was used before (409 `used`). The code recorded this as the owner's choice, limited to five requests an hour per network. It said only that an address registered once, not which client or any of its data. **Closed on 4 Dec** by `fix/used-address-notice`: a used address now gets the reply every address gets, and the notice goes by email to that mailbox, so only its owner learns that it was used.
   - `18910934123c`: a setup token outliving a client deletion. `/api/register-session` now checks the client still exists before it signs anyone in, which closes the hour-long window the finding describes. What was left on 3 Dec: a two-minute session grant already issued when the client is deleted could still be redeemed, and the delete could miss a session started a minute earlier (it finds owners through a KV list, which lags). The client's data is already gone by then; a save in that session could recreate an empty settings record for the deleted id. Low. **Closed on 4 Dec** (`fix/deleted-client-session`): `/api/auth/redeem-grant` refuses a grant whose client is gone, and `requireAuth` refuses any non-admin session whose client is gone, on every request (`clientLive`, a database read). Tests in `claims.mjs`.
   - `d6404f3905e6`, `3a18844dd1ce`, `d62a07fadd99`: sign-up races and email aliasing, about trials and sign-up rules, not about seeing another client's data. **Closed on 4 Dec.** The two races were already fixed by #141 (`ffde6b3`, a database claim on the mailbox and the client ID); #158 added the test for two spellings of one inbox signing up at once. The aliasing one by `fix/plus-tag-providers`: a `+` tag is dropped only at providers whose own help pages say it reaches the same inbox (Gmail, Proton, Fastmail, Yandex), and a used address is released by its key.
3. **By design, worth knowing:**
   - Every admin sees every client (the agency view). There are three admin addresses.
   - A client's campaigns may use the standard templates (the Bytes website's and `agency_demo`'s), so those two accounts' templates are visible to every client. Nothing client-specific should be stored there.
   - The widget's client id is public (it is in each website's page source). With it, anyone can read the widget's display fields and chat with the bot; the rate limits bound that. Nothing else is reachable with it.

## What this does not cover

- It was not run against production. The suite runs the worker's code against an in-memory database and store, with the network off. A live cross-client check (signing in as two real test clients) was not done.
- Cloudflare account access, wrangler secrets and who can deploy are out of scope.
- The suite pins what each route does today. A new route is not checked unless a check is added for it: when a route that reads or writes client data is added, add it to `isolation.mjs`.

## Re-running it

```
cd bytes-website/crm-api-worker
node test/run.mjs isolation
```
