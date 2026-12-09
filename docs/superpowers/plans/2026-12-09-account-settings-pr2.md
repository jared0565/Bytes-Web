# Account settings PR 2: optional 2FA for clients — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A client can turn an authenticator-app 2FA on and off from Account settings. Once it is on, every way a client session is issued asks for the code unless the device is remembered. Wrong codes pause sign-in with escalating pauses. An admin can ask to reset a client's 2FA, and the client approves or declines through an emailed link.

**Architecture:** builds on PR 1 (#175, merge `dace3966`).
- **Already in PR 1:** the D1 `user_2fa` table, `acceptCode` (TOTP, recovery, replay), `inAppCheck`, `recentSignIn`, `setTwoFactorSecret`, `newRecoveryCodes`, `trustFor` (epoch), `sendAccountNotice`, `pendingTwoFactor` (admin-only today) and account.js.
- **PR 2 widens:**
  - `pendingTwoFactor` and `user-verify` to client records;
  - the three client session routes to check 2FA;
  - the per-user sign-in pauses;
- **PR 2 adds:**
  - a D1 table `twofa_resets` for the email-approved reset;
  - a small dashboard module for the approval page.

**Tech Stack:** Cloudflare Worker (Hono) `bytes-website/crm-api-worker/src/index.js` (CRLF), D1 `chatbot-db`, KV `OAUTH_TOKENS`; dashboard ES modules under `bytes-website/public/dashboard/` handed over through `modules.js`; tests `node test/run.mjs <suite>` (crm-api) and `node --test scripts/*.mjs` (website, each listed in `package.json` build).

**Spec:** `docs/superpowers/specs/2026-12-09-account-settings-design.md` (approved 2026-12-09). PR 2 implements its "Delivery: PR 2" items: Turning it on, Turning it off, Every route that issues a client session, Wrong codes at sign-in (clients), Admin reset for a client, the emails, Client deletion.

## Global Constraints

- Line endings: check each file before editing (count `\r` bytes with `tr -cd '\r' | wc -c`). Most are CRLF (`index.js`, `main.js`, `index.html`, `style.css`, `account.js`, `device-forget.js`, `modules.js`, `package.json`, `onboarding/main.js`, `test/account.mjs`, `scripts/test-*.mjs`); `signin-link.js` is LF. Normalise to `\n`, edit, write back the file's own ending; never mix.
- Client 2FA ships whole: commits between tasks may leave intermediate behaviour (Task 2 before Task 3), so nothing merges before Task 7.
- Customer copy: plain voice, sentence case, **no em dashes**, no codes or secrets in any email.
- Admin 2FA rules are unchanged (3 wrong per sign-in; 3 then a 24-hour lock; no Turn off).
- Client pauses: 5 wrong codes end the pending sign-in and pause code entry for that user; each further pause without a success between is 15 min → 1 h → 4 h → 24 h; a success resets the level; each pause emails the account. A pause blocks **code entry only**.
- In-app actions (turn off, new codes, replace, admin's reset confirm) go through `inAppCheck` (5 wrong → 15 min, separate counter).
- Turning on needs `recentSignIn` (iat ≤ 900 s); otherwise the PR 1 reauth flow (`keepAfterSignin`, localStorage, 15 min, one use; PR 1 ruling).
- Every change to "on/off/reset/replace" moves `user_2fa.epoch` to `Date.now()` so every remembered device ends.
- Account notices go through `notify(c, ...)`: `const p = sendAccountNotice(...); try { c.executionCtx.waitUntil(p); } catch { await p; }` (deferred minor M4). Hono's `executionCtx` is a getter that **throws** without a context (hono `dist/context.js` ~95), so optional chaining does not fall back.
- Test harnesses for new suites collect every `waitUntil` promise and `await Promise.all(...)` before asserting on mail; take the mail fake from a suite that has one (`test/maillink.mjs`). PR 1's `account.mjs` notice checks are switched to the same pattern when its callers move to `notify`.
- Reset link: single use, 24 h, stored only as an HMAC hash (`signHmac(token, JWT_SECRET + '|2fa-reset')`), one pending per client (asking again voids the old), at most 3 requests per client per 24 h. Opening the link changes nothing; only a POST with the token decides.
- Dashboard CSS copies the existing cards, buttons and colours (owner ruling 2026-12-09); every control has hover, focus-visible and active states.
- Stage files by name; `aramid check --staged` before every commit; never `--no-verify`.
- Production: no D1 writes or wrangler `--remote` calls without the owner's yes. Since 2026-12-09 `chatbot-db` records 0001–0004 as applied and `migrate:*` name `--config wrangler.toml` (PR #176), so after the merge `npm run migrate:remote` applies only 0005, with the owner's yes. The worker also creates `twofa_resets` lazily.

## Review Focus

1. A client with 2FA on opens an emailed sign-in link in a dashboard tab still running the **old** signin-link.js (deploy window). It gets `{ step: 'verify-2fa', pid }` with no `sessionGrant`. It must not be signed in; the old page shows "expired", which costs one new link. Nothing fails open. (Task 2 tests the server half; Task 5 tests the new page.)
2. A browser remembered **before** the client turned 2FA on (or before a reset) must be asked for the code. The epoch must move on enable, disable, replace and reset approval. Tested in Tasks 1, 2 and 4.
3. During a sign-in pause, a remembered device and a client with 2FA off still sign in. Only code entry is refused, so someone with only the first factor cannot keep the owner out. Tested in Task 3.
4. A mail scanner that fetches the reset link (or POSTs `check`) changes nothing. Approving after expiry, after the request was replaced, or a second time is refused, and only one of two simultaneous approves succeeds. Tested in Task 4.
5. A stolen client session cannot turn 2FA off, make new codes or replace the authenticator without a code. It cannot turn 2FA on without a recent sign-in (checked at start **and** at confirm). Turning on is refused when 2FA is already on, and it emails the owner. Tested in Task 1.
6. The widened `pendingTwoFactor` never turns a client record into an admin session or the reverse: a client record is bound to `clientForEmail(email) === clientId` and to `purpose: 'verify'`. Tested in Task 2.
7. A client's 2FA is read from the **email's** user row (`userForEmail`), never the provider's `social_id` row: the two can differ (callback ~2035), and reading the wrong one would skip the code. Tested in Task 2.

---

### Task 1: Client turns 2FA on and off (server)

**Files:**
- Modify: `bytes-website/crm-api-worker/src/index.js`:
  - the new routes go beside `/api/account/2fa/replace/*` (~1779–1830);
  - `sendAccountNotice` (~2904) gains a waitUntil-capable caller form.
- Test: create `bytes-website/crm-api-worker/test/client2fa.mjs`, starting from `test/account.mjs`'s harness (in-memory SQLite, KV with `getWithMetadata`, `session()`, `totpAt`, Date.now shifts). The client must exist: `email_client:<email>` in KV and a `crm_settings` row, so `clientLive` passes.

**Interfaces:**
- Consumes (PR 1): `accountUser(c)`, `recentSignIn(user)`, `readTwoFactor(env,id) → {enabled, secret, epoch, lastStep, recovery, fromKv}`, `setTwoFactorSecret(env,id,secret,step)`, `newRecoveryCodes(env,id) → string[]`, `inAppCheck(c,id,code) → Response|null`, `acceptCode`.
- Produces:
  - `POST /api/account/2fa/enable/start` → `{ uri, secret }`.
    - Client only: an admin gets 403 "Admins set up 2FA at sign-in."
    - Refused 409 when already on; 403 `{ reauth: true, error }` without a recent sign-in.
    - Keeps the pending secret in KV `totp:enable-secret:<userId>`, TTL 600.
  - `POST /api/account/2fa/enable/confirm {code}` → `{ success, codes }`.
    - Re-checks `recentSignIn` (403 `reauth`) and that 2FA is off (409).
    - Verifies with `verifyTOTPStep(pendingSecret, code)`, as `replace/confirm` (~1800) does. Not through `inAppCheck`: that verifies with `acceptCode`, which returns null whenever 2FA is off (~2839), so every code would count as wrong. Wrong codes are capped by `overIpLimit(c, '2fa-enable', 10, 900)` as `user-enable` does.
    - Calls `setTwoFactorSecret(env, id, secret, step)` with the matched step (so the first code cannot be replayed; sets enabled = 1 and epoch = now) and `newRecoveryCodes`.
    - Deletes the KV key and sends a notice.
  - `POST /api/account/2fa/disable {code}` → `{ success }`.
    - Client only; admin 403. Already off → 400 "Two-factor auth is already off." **before** `inAppCheck` (otherwise every attempt would count as a wrong code).
    - `inAppCheck` next, then clears `secret`, `recovery_json='[]'`, `enabled=0` and every counter, sets `epoch = now`, and sends a notice.
  - `notify(c, userId, subject, text)`: wraps `sendAccountNotice` in `c.executionCtx?.waitUntil`, falling back to an await. Every existing PR 1 caller switches to it.

- [ ] **Step 1: Write the failing tests** in `test/client2fa.mjs`:
  - `enable/start` for a client with a fresh session → 200 with an `otpauth://` uri; with an `iat` 20 min old → 403 `reauth: true`; for an admin → 403.
  - `enable/confirm` with a valid code → `codes.length === 10`, `user_2fa.enabled === 1`, `epoch > 0`, the KV pending key gone, one mail sent (to the client's address, no digits matching the code in its body).
  - A second `enable/start` once on → 409.
  - A device trust issued before enable → `trustFor` returns null afterwards (Review Focus 2).
  - `disable` with a wrong code → 401 and `inapp_fails === 1`; with a valid code → `enabled === 0`, `secret === null`, `recovery_json === '[]'`, epoch moved, notice sent; with no code → 401 and nothing changes (Review Focus 5).
  - `disable` for an admin → 403 even with a valid code; `disable` when already off → 400 and `inapp_fails` unchanged.
  - `enable/confirm` with an `iat` 20 min old → 403 `reauth`; the code used at confirm is refused afterwards as "just used".
  - For a client with 2FA on, `POST /api/account/2fa/recovery` and `replace/confirm` with no or a wrong code → 401 (Review Focus 5).
- [ ] **Step 2: Run** `node test/run.mjs client2fa`. Expected: FAIL (404 on the new routes).
- [ ] **Step 3: Implement** the three routes and `notify` as above.
- [ ] **Step 4: Run** `node test/run.mjs client2fa` → PASS; `node test/run.mjs` → 40/40 suites.
- [ ] **Step 5: Commit** `feat(2fa): clients can turn 2FA on and off from Account settings`.

### Task 2: Every client sign-in asks for the code (server)

**Files:**
- Modify: `src/index.js`:
  - `pendingTwoFactor` (~2174);
  - `user-verify` (~2246);
  - the callback client branch (~2104);
  - `/api/auth/email-signin` (~1126);
  - `/api/register-session` (~763).
- Test: `test/client2fa.mjs`. Keep `test/account.mjs`'s role-rule tests green.

**Interfaces:**
- Produces:
  - **`pendingTwoFactor` role rule:**
    - `role === 'admin'` → as now (`isAdminEmail`).
    - `role === 'client'` → `data.clientId` is a string, `clientForEmail(env, data.email) === data.clientId`, and `purpose === 'verify'` (clients never use the setup route).
    - Anything else → 401.
  - **`user-verify` issues the session from the record:**
    - client → `{ role:'client', clientId, provider, userId }` after `clientLive(env, clientId)` (else 401 "Session expired…");
    - admin → as now.
    - Admin wrong-code rules unchanged. A client wrong code in this task answers 401 "Invalid code." and touches neither `totp:attempts` nor `totp:locked` (the admin 3/24 h lock); Task 3 adds the pauses.
    - A client record whose user no longer has a secret (a reset was approved meanwhile) → 401 "Session expired. Please log in again.", not the admin path's 503.
  - **`clientSignInStep(c, { userId, clientId, provider, email, nonce, trustToken })`** → `{ grant }` or `{ pid }`:
    - 2FA off → grant;
    - on and `trustFor(trustToken) === String(userId)` → grant;
    - otherwise writes `pending_2fa:<pid>` (`purpose:'verify', role:'client', clientId`, lowercased email, `nonce`, `provider`; TTL 600) and returns `{ pid }`.
  - **Which user:** `userId` is always `userForEmail(env, email)` (the callback's `clientUserId`, ~2106): for the 2FA read, for the bypass record's `rec.userId` comparison, for `trustFor`, and for the pending record. Never the callback's `userRecord.id` / provider `userId` (found by `social_id` first, ~2035).
  - **The three routes use it:**
    - the callback's client branch reads the one-time `bypass` record (deleting it, as the admin branch does) and passes `rec.trust` only when `String(rec.userId) === String(clientUserId)`; it redirects `?step=verify-2fa&pid=`;
    - email-signin reads `body.trustToken` and answers `{ success:true, step:'verify-2fa', pid }`;
    - register-session issues no grant when the user has 2FA on and answers `{ success:true }`. The onboarding page already falls back to the sign-in screen (`public/onboarding/main.js` ~392).

- [ ] **Step 1: Write the failing tests:**
  - **Google callback**, for a client with 2FA on:
    - no bypass → redirect `step=verify-2fa`; the pending record has `role:'client'`.
    - with a bypass whose trust is current → `session_grant`.
    - with a trust issued before 2FA was turned on → asked (Review Focus 2).
  - **The same client with 2FA off** → `session_grant`, unchanged.
  - **email-signin:**
    - with 2FA on and no `trustToken` → `step:'verify-2fa'`, no `sessionGrant`, and the link is spent (Review Focus 1);
    - with a current `trustToken` → `sessionGrant`;
    - with another user's `trustToken` → asked.
  - **register-session** for a reused user row with 2FA on → 200 without `sessionGrant`.
  - **user-verify on a client record:**
    - a valid code → `role:'client'` and the record's `clientId`; `rememberDevice` returns a `deviceTrustToken`;
    - a recovery code works once;
    - after the client is deleted (`clientLive` false) → 401.
  - **A client record whose `clientId` no longer maps to its email** → 401.
  - **A client record with `purpose:'setup'`** → 401; a client record never yields `role:'admin'`, and an admin record never yields `role:'client'` (Review Focus 6).
  - **A client whose Google `social_id` row is a different `users` row from their email's row**, with 2FA on the email row → asked for the code (Review Focus 7).
  - **Three wrong client codes** → no `totp:locked` key is written.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `clientSignInStep`, the role rule and the three routes.
- [ ] **Step 4: Run** `node test/run.mjs client2fa account trust signin maillink signup` → PASS; then the full suite.
- [ ] **Step 5: Commit** `feat(2fa): a client with 2FA is asked for the code at every sign-in`.

### Task 3: Escalating sign-in pauses for clients (server)

**Files:**
- Modify: `src/index.js` `user-verify`, client branch only.
- Test: `test/client2fa.mjs`.

**Interfaces:**
- Produces: `clientCodeSlot(c, userId)` → `{ slot }` or a 429 `Response`. It **reserves the attempt before the code is checked**, as `inAppCheck` (~2879) does, so guesses sent at once each take a place:
  - `UPDATE user_2fa SET signin_fails = signin_fails + 1 WHERE user_id = ? AND signin_paused_until <= ? RETURNING signin_fails`; no row → paused (429); `signin_fails > 5` → 429.
  - **Then** `acceptCode`:
    - `'totp'` / `'recovery'` → `signin_fails = 0`, `pause_level = 0`, session;
    - `'used'` → give the slot back (`MAX(signin_fails - 1, 0)`), "just used" (PR 1 rule);
    - wrong with the slot at 5 → `signin_paused_until = now + [15m, 1h, 4h, 24h][min(pause_level, 3)]`, `pause_level + 1`, `signin_fails = 0`, the pending record deleted, one notice, 429;
    - otherwise wrong → 401 "Invalid code."
  - The pending record is not used as a counter (its KV read-modify-write is not atomic, ~2270).
  - Messages: under an hour "Try again in N minutes."; from an hour "Try again in N hours." (`{ error, locked:true, pausedUntil }`).
  - The pause notice: "Someone entered wrong two-factor codes for your BytesFX sign-in, so code entry is paused until <time>. If this wasn't you, someone may know your Google or LinkedIn password: change it." No mention of replacing the authenticator.
  - **The gate runs only where a code is entered** (`user-verify`). `clientSignInStep` never consults the pause.

- [ ] **Step 1: Write the failing tests:**
  - 4 wrong → each 401; the 5th → 429 and an email; while paused, a valid code → 429; after 15 min (shift `Date.now`) a valid code → session and `pause_level` 0.
  - **Escalation:** pause, then 5 more wrong after it ends → 1 h; again → 4 h; again → 24 h; again → 24 h.
  - **During a pause** (Review Focus 3): a remembered device signs in through the callback (`session_grant`); email-signin with a current `trustToken` signs in.
  - **10 codes sent at once, the right one 10th** → the right code is not accepted and at most 5 are checked (pinned as `account.mjs`'s I3 test).
  - **A sign-in pause does not block in-app actions**: during a pause, a signed-in client can still make new recovery codes with a valid code.
  - **A client signing in with a recovery code** → the recovery notice is sent.
  - **A 24-hour pause** reads: Try again in 24 hours.
  - **Admin records** still follow the 3/24 h rule (existing tests stay green).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** the suite → PASS.
- [ ] **Step 5: Commit** `feat(2fa): wrong codes pause a client's sign-in, longer each time`.

### Task 4: Admin reset by client approval, and deletion clean-up (server)

**Files:**
- Modify: `src/index.js`:
  - `ensureAccountSchema` adds `CREATE TABLE IF NOT EXISTS twofa_resets (token_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, user_id INTEGER NOT NULL, admin_email TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', decided_at INTEGER)` and an index on `(client_id, created_at)`;
  - `GET /api/admin/clients` (~1350);
  - `DELETE /api/admin/clients/:id` (~1261).
- Create: `migrations/0005_twofa_resets.sql` (the same idempotent `CREATE … IF NOT EXISTS`).
- Test: create `test/reset2fa.mjs` (same harness).

**Interfaces:**
- Produces:
  - **`clientOwnerIds(env, clientId)` → `[{ userId, email }]`:**
    - every `email_client:*` key (from `list`) whose value is `clientId`, mapped through `userForEmail`;
    - plus, because a `list` can lag a just-written key, `users` rows created in the last 24 h (`created_at > now - DAY_MS`, a bounded scan) whose own `email_client:<lower(email)>` key reads `clientId`;
    - skipping `isAdminEmail` addresses; de-duplicated. Deletion and reset both use it.
  - **`POST /api/admin/clients/:id/2fa-reset {code}`:**
    - admin with a `userId` only; a legacy key session → 403 "Sign in with your Google account to reset 2FA.";
    - **before** the admin's code is checked (so a refusal does not spend an in-app attempt): the client must have at least one owner with 2FA on (else 409), and at most 3 request actions per client in 24 h (counted by distinct `created_at`; else 429);
    - `inAppCheck` on the admin's own code;
    - targets **every** owner of the client with 2FA on (spec: "every owner of that client, normally one"): one row and one emailed link per owner;
    - marks that owner's `pending` row `replaced`, then inserts the new one; a partial unique index `CREATE UNIQUE INDEX IF NOT EXISTS twofa_resets_one_pending ON twofa_resets(client_id, user_id) WHERE status = 'pending'` means two simultaneous requests cannot leave two pending links (the loser answers 409 "A reset was just requested.");
    - the token is `crypto.randomUUID()`, checked with `LINK_TOKEN_RE`, stored only as its HMAC; the link is `<FRONTEND_DASHBOARD_URL>?twofa_reset=<token>`, built as `sendEmailLink` builds its links. The email names who asked and when, and has no codes;
    - answers `{ success, status:'pending', owners: n }`.
  - **`POST /api/2fa-reset/check {token}`** → `{ requestedAt, expiresAt, companyName, status }`; no write. An unknown or expired token → 404 "This link has expired or was already used."
  - **`POST /api/2fa-reset/decide {token, decision}`**, `decision ∈ {'approve','decline'}`:
    - spends the row with `UPDATE … SET status=?, decided_at=? WHERE token_hash=? AND status='pending' AND expires_at > ?`; changes ≠ 1 → 404 as above;
    - **approve:** clears the owner's `user_2fa` (secret NULL, `enabled` 0, `recovery_json` '[]', every counter 0, `pause_level` 0, `epoch` = now), deletes `active_session:<userId>`, sends a confirmation email;
    - **decline:** emails every `ADMIN_EMAILS` address "The client declined the 2FA reset for <clientId>"; nothing else changes.
    - `check` and `decide` are both rate-limited per IP: `overIpLimit(c, '2fa-reset', 20, 3600)`; a token failing `LINK_TOKEN_RE` → the same 404, so nothing can be enumerated.
  - **`GET /api/admin/clients`:** each client gains `twoFactorOn: boolean` and `reset: { status, at } | null` (the newest row: pending, approved, declined or expired, where expired means pending past `expires_at`).
  - **Client deletion:** calls `ensureAccountSchema` first, and computes `clientOwnerIds` **before** the loop that deletes the `email_client:` keys (~1286–1295), or both lookups come back empty. An owner found only through the `users` path gets the same treatment as the loop's (used-mark, key removed, session ended). For every owner, it deletes the `user_2fa` row, the `totp:*` KV keys for that id, the avatar R2 object (`avatarKeyOf(picture)`; deferred minor M6), clears `name`, `picture` and both locks, and deletes that client's `twofa_resets` rows. The reply adds `twoFactorCleared` and `photos` counts.

- [ ] **Step 1: Write the failing tests** in `test/reset2fa.mjs`:
  - **Request:**
    - the admin's wrong code → 401 and `inapp_fails` +1;
    - a key session → 403;
    - a client with 2FA off → 409;
    - valid → one mail to the owner whose link token works for `check`;
    - the 4th request in 24 h → 429;
    - a second request voids the first token (`decide` with the old token → 404).
  - **`check`** called twice → the row is still `pending` (Review Focus 4).
  - **Approve:**
    - → `user_2fa.enabled` 0, the epoch moved, `active_session` gone, a confirmation mail;
    - the same token again → 404;
    - two approves at once → exactly one 200.
  - **Decline:** → status `declined`, 2FA still on, one mail per admin address.
  - **Expired** (shift 25 h): `check` and `decide` → 404, and the client list shows `expired`.
  - **Deletion:**
    - an owner with 2FA and a photo → the `user_2fa` row gone, `totp:*` gone, the R2 object gone, name and picture cleared, `twofa_resets` gone;
    - an owner whose `email_client:` key exists but is missing from the KV `list` result (the fake's `list` omits it, as a lagging list can) is still found, through the `users` row's own key lookup.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `node test/run.mjs` → all suites PASS.
- [ ] **Step 5: Commit** `feat(2fa): an admin can ask to reset a client's 2FA; the client approves or declines by email`.

### Task 5: Account page and sign-in screens for clients (dashboard)

**Files:**
- Modify:
  - `public/dashboard/account.js`;
  - `public/dashboard/index.html`: in `#acc-security-card` add `acc-2fa-on`, `acc-enable` (QR `acc-enable-qr`, key `acc-enable-secret`, link `acc-enable-link`, `acc-enable-code`, `acc-enable-confirm`, `acc-enable-cancel`, `acc-enable-error`) and an off form reusing `acc-2fa-code-form` with a mode;
  - `public/dashboard/signin-link.js` (`showEmailSignin` ~61);
  - `public/dashboard/main.js`: the verify screen, from the `verify-2fa` step;
  - `public/dashboard/style.css`.
- Test:
  - `scripts/test-account-page.mjs`;
  - `scripts/test-dashboard-saves.mjs` (it holds the signin-link tests; graphite `callers makeSigninLink`, decision_grade).

**Interfaces:**
- **account.js `render`:**
  - client with 2FA off → state "Off", `acc-2fa-on` shown, everything else hidden;
  - client with 2FA on → "On · N recovery codes left" with New codes, Replace and **Turn off** shown;
  - admin unchanged (no Turn off).
- **New exports:**
  - `enableStart()`: reauth on 403 `reauth`, as `replaceStart`; QR via `page.renderQr`.
  - `enableConfirm(code)`: shows the codes through `showCodes`, then `refreshDevice()` and `page.onDeviceChanged?.()`.
  - `disable(code)`: on success re-renders as off, calls `refreshDevice()` and `onDeviceChanged`, and shows "Two-factor auth is off."
- **signin-link.js:**
  - the email-signin POST adds `trustToken: localStorage.getItem('bytes_device_trust') || ''` (`page` gains `localStorage`);
  - a reply with `step === 'verify-2fa' && pid` calls `page.showVerify(pid)`, which main.js wires to its existing verify screen.
- **main.js:** the verify screen already shows the server's `data.error` on a pause (PR 1). `showVerify(pid)` hides `email-signin-section` as well as `social-login-section` before showing the code screen.
- **signin-link.js** reads the token as `page.localStorage?.getItem('bytes_device_trust') || ''`: the existing `openedLink` fixtures (`test-dashboard-saves.mjs` ~296, ~375) pass no `localStorage`, and an unguarded read inside the `try` would turn every "expired" case into "Could not reach our servers".
- **Existing test pins to update:** `test-dashboard-saves.mjs` ~483 pins the exact `makeSigninLink({ document, window, fetch, setTimeout, API_BASE, loginError, loginNonce })` line (it gains `localStorage, showVerify`); `test-device-forget.mjs` ~20, 151, 171, 192 pin the notice text below.
- **The login notice must be true in every state** (spec "Remembered devices"): `device-forget.js`'s text becomes "This device was forgotten. If two-factor authentication is on, your next sign-in will ask for your code." A successful `disable` also removes `bytes_device_trust` from this browser.
- **2FA state unknown** (`twoFactor.unknown`, PR 1 M1 fix): the row says "Couldn't load your two-factor status. Reload the page." and shows no buttons, rather than "Off" with Turn on.

- [ ] **Step 1: Write the failing tests:**
  - **account page:**
    - client off → only Turn on visible;
    - Turn on, then QR, then confirm → codes shown and the device row re-asked;
    - Turn on without a recent sign-in → the reauth box;
    - client on → Turn off visible; a wrong code shows the server error and stays on; success → "Off";
    - admin → no Turn off.
  - client on → after disable, `bytes_device_trust` is gone; `twoFactor.unknown` → the "Couldn't load" text and no buttons.
  - **signin-link:**
    - the POST body carries the stored trust token, and a page with no `localStorage` still reaches "expired" on a 401;
    - a `{ step:'verify-2fa', pid }` reply calls `showVerify(pid)` and does **not** call `expired`;
    - a reply with neither grant nor step still says expired.
- [ ] **Step 2: Run** `node --test scripts/test-account-page.mjs scripts/test-dashboard-saves.mjs` → FAIL.
- [ ] **Step 3: Implement**, styles included.
- [ ] **Step 4: Run** both, then `npm run build` → PASS.
- [ ] **Step 5: Commit** `feat(dashboard): clients turn 2FA on and off; the emailed link asks for the code when 2FA is on`.

### Task 6: Reset 2FA in Manage Clients, and the approval page (dashboard)

**Files:**
- Create: `public/dashboard/twofa-reset.js`, exporting:
  - `makeResetRequest(page)` for the client drawer;
  - `makeResetDecision(page)` for the link page.
- Modify:
  - `index.html`:
    - a "Two-factor auth" block in the client drawer above `#mc-danger`: status line `mc-2fa-state`, button `mc-2fa-reset`, own-code form `mc-2fa-code`, `mc-2fa-send`, `mc-2fa-msg`, and the reminder "Confirm this request with the client first, using details already on file.";
    - a login-overlay section `twofa-reset-section` with `twofa-reset-text`, `twofa-reset-approve`, `twofa-reset-decline`, `twofa-reset-result`;
  - `main.js`: drawer open/close calls `resetRequest.show(client)`, and a page load with `?twofa_reset=` calls `resetDecision.open(token)` before any sign-in check;
  - `modules.js`, `style.css`;
  - `package.json` build: add `node --test scripts/test-twofa-reset.mjs`.
- Test: create `scripts/test-twofa-reset.mjs`.

**Interfaces:**
- `makeResetRequest({document, apiFetch, API_BASE}).show(client)`, where client is the `/api/admin/clients` entry:
  - the state reads "Off" / "On" / "Reset requested, waiting for the client" / "Approved" / "Declined" / "Expired";
  - the button is shown only when `twoFactorOn`;
  - sending POSTs `{code}` and shows the server's message.
- `makeResetDecision({document, fetch, API_BASE, history, location}).open(token)`:
  - POSTs `check` only (opening changes nothing) and shows "BytesFX asked on <date> to reset two-factor authentication for <company>.";
  - Approve and Decline each POST `decide`;
  - approve says "Done. You can now sign in without a code. Turn two-factor auth on again from Account settings.";
  - decline says "Nothing was changed: your two-factor authentication is still on. Since you didn't ask for this, consider changing your Google or LinkedIn password.";
  - a 404 says "This link has expired or was already used.";
  - the token is removed from the address bar (`history.replaceState(null, '', location.pathname)`).

- [ ] **Step 1: Write the failing tests:**
  - **Opening a link:** calls only `/api/2fa-reset/check`, never `decide` (Review Focus 4).
  - **The buttons:** approve and decline send the right `decision`, show their results, and disable both buttons after one press.
  - **An expired link** shows the expiry text.
  - **The drawer:** the states render from the list entry; no button when 2FA is off; a wrong code shows the server error; a success shows "Reset requested, waiting for the client".
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `node --test scripts/test-twofa-reset.mjs` and `npm run build` → PASS.
- [ ] **Step 5: Browser check:**
  - Vite on 5199 at `/dashboard/index.html` with a fake API, at 1280 and 390 px.
  - Cover: a client turning 2FA on and off; the drawer reset request; the approval page (approve, decline, expired).
  - Screenshots go to `output/playwright/pr2-*.png`.
- [ ] **Step 6: Commit** `feat(dashboard): admins ask for a client's 2FA reset; the client approves or declines from the email`, including this plan.

### Task 7: Whole-branch check and report

- [ ] **Step 1:** `node test/run.mjs` (all suites) and `npm run build`; read both outputs.
- [ ] **Step 2:** a fresh whole-branch review on the most capable model, given this plan's Review Focus and the ledger rulings. One fix pass, each fix test-first.
- [ ] **Step 3:** report to the owner, ending with "*Should I open a PR and merge it?*".
  - **After merge:** `twofa_resets` is created lazily, so no migration is needed. Optional, with the owner's yes: record 0001–0005 in `d1_migrations` so `migrate:remote` becomes safe.
  - **Release note:** clients can now turn 2FA on in Account settings.
