# Account settings, PR 1 (the Account page) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the avatar menu's "Profile Settings" (which opens business settings) with an "Account settings" page holding only the signed-in person's Profile, Security and Preferences. Underneath, put the 2FA data the page needs on a sound footing: D1, recovery codes, replace authenticator, and device trust with an epoch.

**Architecture:**
- **crm-api (Hono Worker):**
  - `ensureAccountSchema(env)` adds two `users` columns and a `user_2fa` table on first use, as the existing `ensure*` helpers do. Migration 0004 records the same change.
  - A small set of 2FA helpers reads D1 first and falls back to the old KV secret (`totp:secret:<id>`), moving it on first use.
  - New routes live under `/api/account/`.
- **Dashboard:** a new module `account.js` (`makeAccountPage(page)`), handed over through `modules.js`, drives a new `#account-view` section.
- **What PR 1 leaves alone:** client sign-in routes and the client 2FA UI. Those are PR 2.

**Tech Stack:** Cloudflare Workers + Hono, D1 (SQLite), KV, R2. Vanilla-JS dashboard (Vite build). Tests: crm-api `test/*.mjs` via `node test/run.mjs` (prints PASS/FAIL), dashboard `node --test scripts/*.mjs` (listed in the `build` script).

**Spec:** `docs/superpowers/specs/2026-12-09-account-settings-design.md` (approved 2026-12-09). The sections PR 1 implements:
- Delivery (PR 1)
- The page
- Avatar menu
- One identity per email
- Profile on the server
- Two-factor auth: Storage, Recovery codes, Replace authenticator, the in-app counter, Remembered devices, and the `user-verify`/`user-enable` role rules

## Global Constraints

- Every `users` lookup and insert uses `lower(trim(email))`. A client's user id always comes from `userForEmail(<email_client address>)`.
- `device:<token>` values stay `String(userId)`. The issue time goes in KV metadata `{ at }`. A trust counts only if `at > user_2fa.epoch` (a missing `at` counts as 0, and a missing epoch counts as 0).
- 2FA state is read from D1 `user_2fa`. `totp:secret:<id>` in KV is only a fallback, copied to D1 on the first accepted code, then deleted.
- A code is accepted only for a time step greater than `user_2fa.last_step`.
- Recovery codes: 10, in the form `xxxx-xxxx`, from the alphabet `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no I, L, O, 0, 1). They are accepted in any case and with or without the hyphen. Only `signHmac(normalised, JWT_SECRET + '|recovery')` hashes are stored. A code is spent with a conditional `UPDATE … WHERE recovery_json = ?`.
- A recent sign-in means JWT `iat` within 15 minutes.
- The in-app wrong-code limit is 5, then 15 minutes (`inapp_fails`, `inapp_paused_until`).
- New routes go under `/api/account/`. They use PUT, POST or DELETE only (the CORS allow-list has no PATCH).
- Avatar:
  - server limit 2 MB, read from `Content-Length` before the body;
  - the type is sniffed from the magic bytes (JPG, PNG, WebP) and stored as the sniffed type;
  - R2 key `avatars/<uuid>`;
  - 20 uploads an hour per user;
  - served with `Cross-Origin-Resource-Policy: cross-origin`, `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Cache-Control: public, max-age=3600`.
- Name: 1 to 80 characters, trimmed, refusing `[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]`.
- Copy:
  - plain voice, sentence case, no em dash;
  - "Account settings" (menu item and page title);
  - "Your email is how you sign in. It can't be changed here.";
  - "For your security, sign in again to do this.";
  - "This sign-in has no account profile.".
- Dashboard CSS matches the existing cards (owner ruling 2026-12-09).
- Every commit runs `aramid check --staged`. Never `--no-verify`. Stage files by name.

## Review Focus

1. **An admin whose 2FA secret is still only in KV signs in after the deploy.** The code must be accepted, the secret moved to D1, and the KV key deleted, with no lock-out. This is tested in Task 3.
2. **A remembered device with an old plain record, or a record with no metadata,** must keep skipping the code, until the user's epoch moves past it. Tested in Task 4.
3. **A `pending_2fa` record written before the deploy** (no role) is refused rather than turned into an admin session. Admin sessions follow `ADMIN_EMAILS` at verify time. Tested in Task 3.
4. **An upload that lies about its type** (HTML or SVG sent as `image/png`), or a body with no `Content-Length`, is refused, and nothing is stored. Tested in Task 2.
5. **"Saved" shows only after the server says OK,** and "This device: remembered" only after `device-status` says `trustedForMe`. Tested in Task 5.

---

### Task 1: One identity per email, the schema, and the locked provider refresh

**Files:**
- Modify: `bytes-website/crm-api-worker/src/index.js`:
  - `userForEmail` (~1016);
  - the OAuth callback user lookup, insert and refresh (~1836-1848);
  - the client branch user id (~1876-1896);
  - client deletion's owner lookup (~1271);
  - add `ensureAccountSchema` near `ensureSignupColumns` (~2554).
- Create: `bytes-website/crm-api-worker/migrations/0004_account_settings.sql`
- Modify: `bytes-website/crm-api-worker/package.json`: in `migrate:local` and `migrate:remote`, change `crm-database` to `chatbot-db` (the binding's `database_name`).
- Test: `bytes-website/crm-api-worker/test/account.mjs`. Start from `test/trust.mjs`'s harness: in-memory SQLite `users`, the KV Map, Google played through `fetch`, the cookie jar and the `signIn` helper. Then add:
  - `getWithMetadata` on the KV fake: store `{ value, metadata }`;
  - a `FILES` R2 fake (`put`, `get`, `delete` on a Map).

**Interfaces:**
- Produces:
  - `async function ensureAccountSchema(env): Promise<void>`. It is idempotent, sets `accountSchemaReady`, and resets it on error.
  - `users.name_locked`, `users.picture_locked`.
  - The `user_2fa` table:

    ```
    user_id INTEGER PRIMARY KEY, secret TEXT, enabled INTEGER NOT NULL DEFAULT 0,
    recovery_json TEXT NOT NULL DEFAULT '[]', epoch INTEGER NOT NULL DEFAULT 0, last_step INTEGER NOT NULL DEFAULT 0,
    signin_fails INTEGER NOT NULL DEFAULT 0, signin_paused_until INTEGER NOT NULL DEFAULT 0, pause_level INTEGER NOT NULL DEFAULT 0,
    inapp_fails INTEGER NOT NULL DEFAULT 0, inapp_paused_until INTEGER NOT NULL DEFAULT 0
    ```

  - `userForEmail(env, email)`, now matching on `lower(trim(email))`.

- [ ] **Step 1: Write the failing tests** in `test/account.mjs`:

```js
// (1) a provider email in mixed case finds the existing lowercase row, no second row
//     seed users (7, 'boss@bytesfx.test'); Google returns email 'Boss@BytesFX.test'
ok('a mixed-case provider email signs in to the same user', db.prepare('SELECT COUNT(*) n FROM users').get().n === 1);
// (2) userForEmail matches case-insensitively
ok('userForEmail ignores case', await mod.__internals.userForEmail(env, 'BOSS@bytesfx.test') === 7);
// (3) a locked name and photo survive a provider sign-in; unlocked ones refresh
//     set name='Mine', name_locked=1, picture='https://x/p', picture_locked=1; sign in (Google name 'Bea Boss', picture 'https://g/new')
ok('a locked name is kept', row.name === 'Mine');
ok('a locked photo is kept', row.picture === 'https://x/p');
//     unlock both, sign in again
ok('an unlocked name refreshes from the provider', row.name === 'Bea Boss');
// (4) the schema is made on first use, even on a database without the columns
ok('ensureAccountSchema adds the columns and the table', cols.includes('name_locked') && cols.includes('picture_locked') && tables.includes('user_2fa'));
// (5) a refresh that hits a schema error does not end the sign-in in auth_failed
//     (make ALTER/UPDATE throw once through a wrapped prepare)
ok('a schema fault does not block sign-in', s.step === 'verify-2fa' || !!s.grant);
```

  Add `'userForEmail'` and `'ensureAccountSchema'` to the `__internals` list in `test/run.mjs`.

- [ ] **Step 2: Run** `cd bytes-website/crm-api-worker && node test/run.mjs account`
  - Expected: FAIL on (1) (two rows), (3) and (4). (2) may pass if the link email is already lowercase; it must still pass after the change.
- [ ] **Step 3: Implement.**
  - `ensureAccountSchema`: `ALTER TABLE users ADD COLUMN … DEFAULT 0` (each in try/catch) and `CREATE TABLE IF NOT EXISTS user_2fa (…)`.
  - Lookups use `WHERE lower(email) = ?` with the lowercased value. The callback inserts the email lowercased.
  - The refresh is one UPDATE with `CASE WHEN name_locked = 0 …`, after `ensureAccountSchema`, wrapped in try/catch that logs and carries on.
  - The client branch's `userId` becomes `await userForEmail(c.env, email)`.
  - Deletion's owner lookup uses `lower(email) = ?`.
  - `0004_account_settings.sql` holds the same DDL plus `UPDATE users SET email = lower(trim(email)) WHERE email IS NOT NULL;`.
- [ ] **Step 4: Run** `node test/run.mjs account trust signin signup delc`
  - Expected: all ✓.
- [ ] **Step 5: Commit**
  - Stage `src/index.js`, `migrations/0004_account_settings.sql`, `package.json`, `test/account.mjs` and `test/run.mjs`.
  - Run `aramid check --staged`.
  - `git commit -F <msg>` with the message "fix(auth): one user per email whatever its case; provider sign-ins keep an edited name and photo".

### Task 2: Profile routes and the avatar

**Files:**
- Modify: `bytes-website/crm-api-worker/src/index.js`:
  - new routes after `/api/auth/me`;
  - `/api/auth/me` (~1692);
  - the secure-headers middleware (~45-47), so `/api/avatar/*` gets `crossOriginResourcePolicy: 'cross-origin'`.
- Test: `test/account.mjs` (extend).

**Interfaces:**
- Produces:
  - `PUT /api/account/profile` `{ name } | { resetName: true } | { resetPhoto: true }` → `{ success, name, picture }`, or `400 { error, field }`;
  - `PUT /api/account/photo` (raw body) → `{ success, picture }`;
  - `DELETE /api/account/photo` → `{ success }`;
  - `GET /api/avatar/:id`;
  - `/api/auth/me` adds `hasProfile: boolean`, `signInEmail: string` and `twoFactor: { enabled, required, recoveryLeft }`. `twoFactor` comes from Task 3's `readTwoFactor`, so until then it returns `{ enabled:false, required: role==='admin', recoveryLeft:0 }`.
  - `function sniffImage(bytes: Uint8Array): 'image/jpeg'|'image/png'|'image/webp'|null`.

- [ ] **Step 1: Write the failing tests:**

```js
ok('a name is saved and locked', st === 200 && row.name === 'Bea B.' && row.name_locked === 1);
ok('an empty name is refused', st === 400 && j.field === 'name');
ok('an 81-character name is refused', st === 400);
ok('a bidi-override in a name is refused', st === 400);           // 'Bea‮B'
ok('PUT is allowed by CORS for the dashboard', pre.headers.get('Access-Control-Allow-Methods').includes('PUT'));
ok('a PNG is stored under avatars/ and the picture points to it', st === 200 && /\/api\/avatar\/[0-9a-f-]{36}$/.test(j.picture) && files.size === 1);
ok('an HTML file sent as image/png is refused and nothing is stored', st === 400 && files.size === 1);
ok('an upload without Content-Length is refused', st === 411 || st === 400);
ok('an upload over 2 MB is refused before reading', st === 413);
ok('a second upload deletes the first object', files.size === 1);
ok('the avatar is served with CORP cross-origin and a sandbox CSP',
   r.headers.get('Cross-Origin-Resource-Policy') === 'cross-origin' && /sandbox/.test(r.headers.get('Content-Security-Policy')) && r.headers.get('Content-Type') === 'image/png');
ok('an unknown or non-uuid avatar id is a 404', st404 === 404);
ok('removing the photo clears it, locks it and deletes the object', row.picture === '' && row.picture_locked === 1 && files.size === 0);
ok('the 21st upload in an hour is refused', st === 429);
ok('/me reports hasProfile and the sign-in email', j.hasProfile === true && j.signInEmail === 'boss@bytesfx.test');
ok('a key session (no userId) has no profile, and the profile route refuses it', me.hasProfile === false && put === 403);
```

- [ ] **Step 2: Run** `node test/run.mjs account`
  - Expected: the new checks FAIL with 404s.
- [ ] **Step 3: Implement** the routes per the Global Constraints:
  - Reuse `overIpLimit`'s KV pattern for the per-user upload limit (key `avatar-up:<userId>`).
  - `picture` = `${new URL(c.req.url).origin}/api/avatar/<uuid>`.
  - The previous object is found from the old `picture` when it matches that pattern.
  - Missing `env.FILES` → 503 "Photo upload is not available right now."
- [ ] **Step 4: Run** `node test/run.mjs account trust harden sec`
  - Expected: all ✓.
- [ ] **Step 5: Commit** with "feat(account): save your name and photo".

### Task 3: 2FA in D1: secret move, replay guard, recovery codes, replace authenticator, role-checked verify

**Files:**
- Modify: `bytes-website/crm-api-worker/src/index.js`:
  - `verifyTOTP` (~186), to return the matched step;
  - `pendingTwoFactor` (~1961);
  - `user-setup`, `user-enable` and `user-verify` (~1976-2080);
  - new helpers near `issueDeviceToken`;
  - new `/api/account/2fa/*` routes.
- Test: `test/account.mjs` (extend). `test/trust.mjs` must stay green.

**Interfaces:**
- Produces:
  - `async function verifyTOTPStep(secret, code): Promise<number|null>`, returning the matched time step. `verifyTOTP` stays as a wrapper.
  - `async function readTwoFactor(env, userId): Promise<{ enabled, secret, recoveryLeft, epoch, lastStep, fromKv }>`. It falls back to `totp:secret:<id>` in KV, with `enabled = true` when that exists.
  - `async function acceptCode(env, userId, code): Promise<'totp'|'recovery'|null>`. It applies the replay guard and spends recovery codes. On a KV-only secret it writes the D1 row and deletes the KV key.
  - `async function newRecoveryCodes(env, userId): Promise<string[]>` (10, stored as hashes).
  - `async function inAppCheck(c, userId, code): Promise<Response|null>`. It returns an error Response (401 wrong code, 429 paused, 400 missing) or null when accepted, and counts `inapp_fails`.
  - `const recentSignIn = (user) => Date.now()/1000 - (user.iat||0) <= 900`.
  - Routes:
    - `POST /api/account/2fa/recovery { code }` → `{ codes }`;
    - `POST /api/account/2fa/replace/start` → `{ uri, secret }` (recent sign-in required);
    - `POST /api/account/2fa/replace/confirm { code, newCode }` → `{ codes }`.
  - `pending_2fa` records always carry `role` and `clientId`. `user-verify` issues admin only when `role==='admin'` and the record's email is in `ADMIN_EMAILS`; a record without a role gets 401 "Session expired. Please log in again."
  - `user-enable` writes the D1 row and returns `recoveryCodes` alongside the session.
  - `async function sendAccountNotice(env, email, subject, bodyHtml)`: `sendMail(await getMailSettings(env, HOUSE_CLIENT_ID), email, subject, emailShell(…))`. It logs and swallows failures.

- [ ] **Step 1: Write the failing tests:**

```js
ok('a KV-only secret still signs in, and moves to D1', st === 200 && d1.secret === SECRET && !kv.has('totp:secret:7'));
ok('the same code twice is refused the second time', st2 === 401);
ok('a role-less pending record is refused', st === 401);
ok('an admin record for an email no longer in ADMIN_EMAILS is refused', st === 401);
ok('first setup returns 10 recovery codes in xxxx-xxxx form', j.recoveryCodes.length === 10 && j.recoveryCodes.every(c => /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(c)));
ok('recovery codes are stored only as hashes', !JSON.stringify(row).includes(codes[0]));
ok('a recovery code signs in, lowercase and without the hyphen', st === 200);
ok('a recovery code works once', st2 === 401);
ok('two uses of one code at the same moment: only one succeeds', results.filter(x => x === 200).length === 1);
ok('new recovery codes need a current code, and replace the old ones', st === 200 && old.every(c => !accepted(c)));
ok('replace needs a recent sign-in', stOld === 403 && /sign in again/i.test(jOld.error));
ok('replace confirms with the old code and a code from the new secret, bumps the epoch and returns codes', st === 200 && d1.secret === NEW && d1.epoch > before && j.codes.length === 10);
ok('5 wrong in-app codes pause the actions for 15 minutes', sts.slice(0,5).every(s => s === 401) && sts[5] === 429);
ok('the in-app pause does not pause sign-in', signInCodeAccepted);
ok('/me reports twoFactor for the admin', me.twoFactor.enabled && me.twoFactor.required && me.twoFactor.recoveryLeft === 10);
```

- [ ] **Step 2: Run** `node test/run.mjs account trust`
  - Expected: the new checks FAIL. trust ✓ before the change.
- [ ] **Step 3: Implement.**
  - The counter updates use `UPDATE user_2fa SET inapp_fails = inapp_fails + 1 … RETURNING inapp_fails`.
  - The admin lock rules in `user-verify` (KV `totp:attempts`/`totp:locked`) stay as they are.
  - A sign-in by recovery code sends `sendAccountNotice` "A recovery code was used to sign in". New codes send "New recovery codes were made", and replace sends "Your authenticator was replaced". Each says what happened and when, and contains no codes.
- [ ] **Step 4: Run** `node test/run.mjs`
  - Expected: every suite ✓. trust.mjs still passes unchanged; its records are KV-only and must move to D1 transparently.
- [ ] **Step 5: Commit** with "feat(2fa): recovery codes, replace authenticator and replay guard, with 2FA kept in D1".

### Task 4: Remembered devices: issue time, epoch, device-status

**Files:**
- Modify: `bytes-website/crm-api-worker/src/index.js`:
  - `issueDeviceToken` (~555);
  - `/api/auth/device-bypass` (~1740);
  - the callback's trust check (~1918-1924);
  - new `POST /api/account/device-status`.
- Test: `test/account.mjs` (extend). `test/trust.mjs` stays green.

**Interfaces:**
- Produces:
  - `async function trustFor(env, token): Promise<string|null>`, returning the userId only if `device:<token>` exists and `metadata.at` (default 0) is greater than that user's epoch.
  - `issueDeviceToken` writes `put(key, String(userId), { expirationTtl, metadata: { at: Date.now() } })`.
  - `POST /api/account/device-status { trustToken }` → `{ trustedForMe: boolean }` (requireAuth).
- Consumes: `readTwoFactor` (Task 3) for `epoch`.

- [ ] **Step 1: Write the failing tests:**

```js
ok('a new trust is stored as the plain user id with an issue time', kv.get('device:'+t).value === '7' && kv.get('device:'+t).metadata.at > 0);
ok('an old plain record with no metadata still skips the code', s.grant && !s.step);
ok('after the epoch moves (replace), every older trust stops skipping the code', s.step === 'verify-2fa');
ok('device-status: true for my current trust', j.trustedForMe === true);
ok('device-status: false for another user\'s trust, an ended one, or a bad token', a === false && b === false && c === false);
```

- [ ] **Step 2: Run** `node test/run.mjs account`
  - Expected: FAIL on the epoch and device-status checks.
- [ ] **Step 3: Implement.**
  - device-bypass and the callback both use `trustFor`.
  - Logout's forget is unchanged: it deletes by token.
- [ ] **Step 4: Run** `node test/run.mjs`
  - Expected: all ✓.
- [ ] **Step 5: Commit** with "feat(2fa): a remembered device ends when the authenticator changes; the page can ask whether it is remembered".

### Task 5: The Account settings page, the menu and the cog

**Files:**
- Create: `bytes-website/public/dashboard/account.js`
- Create: `bytes-website/scripts/test-account-page.mjs`, added to `package.json` `build` after `test-device-forget.mjs`.
- Modify:
  - `public/dashboard/modules.js`: import and hand over `makeAccountPage`.
  - `public/dashboard/index.html`:
    - rename `#dd-profile-settings` to `#dd-account-settings` with the label "Account settings";
    - add `aria-expanded="false" aria-controls="user-dropdown-menu"` on `#user-avatar-btn`;
    - new `<section id="account-view" class="view hidden">` with the three cards;
    - the setup screen gets a recovery-codes step (`#setup-2fa-codes`);
    - the verify screen gets a "Use a recovery code" link.
  - `public/dashboard/main.js`:
    - the avatar menu handlers (~704-760): Escape closes and focuses the button, and `aria-expanded` stays in step;
    - `switchView` (~790) knows `account`;
    - the cog is shown for clients with the title "Business settings" (~480-488);
    - `submitSetup` (~366-395) shows the returned recovery codes before `showDashboard()`;
    - the verify input swaps `maxlength`/`inputmode` for a recovery code;
    - the lock message comes from the server's text, not "locked for 24 hours".
  - `public/dashboard/device-forget.js`: `syncMenuItem` and the new Security row show only when `device-status` says `trustedForMe`, for any role. The login notice text is unchanged for admins.
  - `public/dashboard/style.css`: account cards, matching the existing cards.

**Interfaces:**
- Consumes: `/api/auth/me` (`hasProfile`, `signInEmail`, `twoFactor`), the Task 2 and Task 3 routes, and `POST /api/account/device-status`.
- Produces:

  ```
  makeAccountPage({ document, localStorage, apiFetch, API_BASE, getRole, onProfileSaved, deviceForget })
    → { open(), render(me), saveName(), uploadPhoto(file), removePhoto(), newRecoveryCodes(code),
        replaceStart(), replaceConfirm(code, newCode), refreshDevice() }
  async function downscaleImage(file, { max = 512, type = 'image/webp' }, deps) → Blob
  ```

  `deps` holds `createImageBitmap` and `OffscreenCanvas`/`document`, injected for tests.

- [ ] **Step 1: Write the failing tests** in `scripts/test-account-page.mjs`, with a fake page and fake `apiFetch`, in the style of `test-device-forget.mjs`:

```js
test('the page shows only Profile, Security and Preferences, nothing of the business', ...)  // no companyName, no branding ids inside #account-view
test('Save is disabled until the name changes', ...)
test('"Saved" shows only after the server answers OK; a 400 shows the server error under the field', ...)
test('a key session shows "This sign-in has no account profile." and only Preferences', ...)
test('an admin with no recovery codes sees "No recovery codes yet" and Create recovery codes', ...)
test('"This device" shows only when device-status says trustedForMe', ...)
test('the photo is downscaled to at most 512 px and re-encoded before upload', ...)
test('a failed upload keeps the old photo and says why', ...)
test('the avatar menu: Escape closes it, focus returns to the button, aria-expanded follows', ...)   // reads index.html + main.js wiring
test('the menu item reads "Account settings" and the cog is shown to clients as "Business settings"', ...)
test('the verify screen accepts a recovery code: maxlength and inputmode swap', ...)
test('first admin setup shows the recovery codes before the dashboard', ...)
test('"sign in again" keeps the way back in sessionStorage, and the next dashboard load opens Account settings (any sign-in route)', ...)
test('"Use my name from Google/LinkedIn" and "Use my Google/LinkedIn photo" send resetName / resetPhoto', ...)
```

- [ ] **Step 2: Run** `cd bytes-website && node --test scripts/test-account-page.mjs`
  - Expected: FAIL with ERR_MODULE_NOT_FOUND (account.js missing).
- [ ] **Step 3: Implement** `account.js`, the HTML, the CSS and the main.js wiring.
  - Load the `frontend-design` skill first.
  - Copy wording from the Global Constraints.
  - "Copy" and "Download .txt" for recovery codes: the codes are shown once and are not kept in storage.
- [ ] **Step 4: Run** `npm run build`
  - Expected: all node tests pass and the Vite build succeeds.
- [ ] **Step 5: Browser check.**
  - Vite on 5199, `/dashboard/index.html`, with a fake API set up before the first load.
  - At 1280px and 390px, check:
    - the client and admin pages;
    - the name save ok and error;
    - photo upload and remove;
    - recovery codes create;
    - this device;
    - the menu by keyboard.
  - Screenshots go to `output/playwright/account-*.png`.
- [ ] **Step 6: Commit** with "feat(dashboard): Account settings: your profile, security and preferences, apart from the business settings". The commit also includes the spec and this plan.

### Task 6: Whole-branch check

- [ ] **Step 1:** `cd bytes-website/crm-api-worker && node test/run.mjs`
  - Expected: every suite ✓. Redirect the output to a file and read the exit code directly.
- [ ] **Step 2:** `cd bytes-website && npm run build`
  - Expected: success.
- [ ] **Step 3:** Final whole-branch review (executing-plans: a fresh reviewer, given the Review Focus above).
- [ ] **Step 4:** Report to the owner, ending with "*Should I open a PR and merge it?*"
  - **After the merge (optional; the worker's lazy `ensureAccountSchema` already covers it):** do NOT run `npm run migrate:remote` blind. Until this PR it pointed at a database that does not exist, so `chatbot-db` has probably never recorded 0001 to 0003, and wrangler would run them first: 0001 would add a duplicate email template and 0002 would fail on columns that exist. First, with the owner's yes, read `wrangler d1 migrations list chatbot-db --remote`. If 0001 to 0003 show as unapplied, apply 0004 alone, again with the owner's yes: `wrangler d1 execute chatbot-db --remote --file migrations/0004_account_settings.sql` (it is idempotent).
  - **The deploy note:** admins' recovery codes start at "No recovery codes yet".
