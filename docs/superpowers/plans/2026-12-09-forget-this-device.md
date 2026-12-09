# Forget This Device Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin make this browser forget its 30-day 2FA trust: from the avatar menu ("Forget this device and log out"), and from the login screen ("Forget this device").

**Architecture:**
- **Server:** the trust is carried only by the token the dashboard stores. The `device_token` cookie stops carrying it. `POST /api/auth/logout` gains a `forgetDevice` mode that deletes the trust record first, and changes nothing else if that fails.
- **Page:** one dashboard module, `device-forget.js`, handles both buttons and the notice after a reload.

**Tech Stack:** Cloudflare Worker (Hono) in `bytes-website/crm-api-worker`; plain-JS dashboard plus ES modules in `bytes-website/public/dashboard`; tests are crm-api `test/*.mjs` (PASS/FAIL lines, `node test/run.mjs`) and `node --test` scripts in `bytes-website/scripts`.

**Spec:** `docs/superpowers/specs/2026-12-09-forget-this-device-design.md`

## Global Constraints

- **Customer wording, exact and approved:**
  - Menu item: "Forget this device and log out"
  - Login-screen button: "Forget this device"
  - Notice title: "Device forgotten"
  - Notice text: "This device was forgotten. Your next sign-in will ask for your 2FA code."
  - Failure: "This device could not be forgotten. Check your connection and try again."
- **Wording rule:** no em dash in customer copy.
- **Success:** only `res.ok && data.forgotten === true` counts. `{ success: true }` alone is a failure.
- **Plain logout** (no body) is unchanged and keeps the trust (#173).
- **Interactive states:** every new clickable element has hover, focus-visible and active states. Never `transition-all`. Invoke the `frontend-design` skill before writing the markup and CSS (project rule in `CLAUDE.md`).
- **Git:** stage by name; never `--no-verify`; run `aramid check --staged` before each commit; commit messages via `-F`.

## Review Focus

1. A forget whose KV delete throws must leave the session alive and the token stored. Tests: Task 1 Step 1, check (d); Task 2 Step 1, the 500 case.
2. A plain logout from a dashboard deployed before the worker gets `{ success: true }`. The page must report a failure, not "forgotten". Test: Task 2 Step 1, "200 without forgotten".
3. A browser that blocks third-party cookies sends only the stored token, and the forget must still work. Test: Task 1 Step 1, check (b), with no cookie jar.
4. A bypass minted just before a forget must not skip the code afterwards. Test: Task 1 Step 1, check (g).
5. Clicking while a request is in flight must not send a second request. Test: Task 2 Step 1, "double click sends once".

---

### Task 1: Server: the stored token is the only trust, and Logout can forget it

**Files:**
- Modify: `bytes-website/crm-api-worker/src/index.js`
  - `checkDeviceToken` / `issueDeviceToken` (~550-565)
  - `POST /api/auth/logout` (~1653-1676)
  - `GET /api/auth/device-bypass` (~1726-1748)
  - the OAuth callback's trust branch (~1914-1925)
- Test: `bytes-website/crm-api-worker/test/trust.mjs`

**Interfaces:**
- **Produces** `POST /api/auth/logout`, with optional JSON body `{ forgetDevice: true, trustToken: '<uuid>' }`:
  - **Success:** 200 `{ success: true, forgotten: true }`, with the session ended and the `session` and `device_token` cookies deleted.
  - **Malformed:** 400 `{ error }` when the JSON is bad or `trustToken` is not a UUID. Nothing changes.
  - **Failure:** 500 `{ error }` when the delete fails. Nothing else changes.
- **Produces** `GET /api/auth/device-bypass?trust_token=<uuid>`: replies `{ token }` or `{ token: null }`. It reads the query only, never a cookie. The `device_bypass:<uuid>` value becomes JSON `{ userId, trust }`.
- **Unchanged:** a plain logout with no body.

- [ ] **Step 1: Write the failing checks in `test/trust.mjs`.** Append them after the existing checks, re-using `signIn`, `call`, `totp` and `jar`. Before each check, put the device back with a fresh sign-in, code and box ticked, using a helper `remember()` that returns `{ trust, session }`.
  - (a) `call('POST','/api/auth/logout',{ forgetDevice:true, trustToken: trust }, session)` replies 200 with `forgotten === true`. Then `signIn(trust)` returns `step === 'verify-2fa'`.
  - (b) The same, with `jar.clear()` before the logout, so no cookie is sent: still `forgotten === true`, and the next sign-in asks for the code.
  - (c) A plain `call('POST','/api/auth/logout', null, session)` keeps the trust: `signIn(trust)` returns a `grant`. The existing check covers this; keep it.
  - (d) Replace `KV.delete` for that one call with one that throws when the key starts with `device:`. The reply is not 2xx and has no `forgotten`. `kv.get('active_session:7')` still exists, and `signIn(trust)` still returns a `grant`. Restore `KV.delete` afterwards.
  - (e) `trustToken: 'not-a-uuid'` returns 400. Plant `kv.set('device:not-a-uuid','7')` first and assert it is still there.
  - (f) **A kicked session:**
    1. Remember the device, keep `oldSession`, then sign in again to get a newer session.
    2. Forget using `oldSession`.
    3. The trust is gone, and `active_session:7` still holds the newer session's id.
  - (g) **A bypass minted before the forget:**
    1. Mint a bypass with `call('GET','/api/auth/device-bypass?trust_token='+trust)`, then forget.
    2. Start a sign-in with `&bypass=<that token>` (copy `signIn`'s start and callback lines).
    3. It lands on `step === 'verify-2fa'`.
  - (h) **The cookie no longer trusts on its own:**
    1. Remember the device, then plant `jar.set('device_token', trust)`.
    2. `signIn('')` with no stored token lands on `verify-2fa`.

- [ ] **Step 2: Run and see the new checks fail**

  Run: `cd bytes-website/crm-api-worker && node test/run.mjs trust`

  Expected: `✗ trust:` with FAIL lines for (a), (b), (d) and (g), and for (h) and the bad-JSON part of (e) where the old code differs. The existing 8 checks still PASS.

- [ ] **Step 3: Implement in `src/index.js`**
  - `issueDeviceToken(c, userId)`: keep the KV put and `return deviceToken`, and drop the `setCookie`.
  - Delete `checkDeviceToken` and its call in the callback (`if (!trusted) trusted = await checkDeviceToken(c, userId);`).
  - `device-bypass`: remove the cookie fallback. With a `trust_token` whose `device:` record exists, store `device_bypass:<new uuid>` as `JSON.stringify({ userId, trust: trustToken })` (TTL 600) and return it. Otherwise return `{ token: null }`.
  - **The callback, when there is a bypass:**
    1. Parse the bypass record. A record that is not JSON counts as untrusted, which covers old plain-string records.
    2. Trust it only if `String(rec.userId) === String(userId)` and `await KV.get('device:'+rec.trust) === String(userId)`.
    3. Delete the bypass record either way.
  - **Logout:**
    1. If the `Content-Type` contains `application/json`, parse the body. A parse error returns 400 before anything else.
    2. If `body.forgetDevice === true`: check that `trustToken` matches `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/`, or return 400.
    3. Then `try { await KV.delete('device:'+trustToken) } catch { return c.json({ error: 'Could not forget this device.' }, 500) }`, before and outside the existing session clean-up `try`.
    4. Then run the existing session clean-up unchanged, and `deleteCookie('device_token', { httpOnly:true, secure:true, sameSite:'None', path:'/' })` as well as `session`.
    5. Reply `{ success: true, forgotten: true }` in forget mode, `{ success: true }` otherwise.
  - Replace the #173 comment in logout with one saying a plain logout keeps the trust and `forgetDevice` deletes it first.

- [ ] **Step 4: Run and see everything pass**

  Run: `node test/run.mjs trust`, then `node test/run.mjs`

  Expected: `✓ trust:` with every check passing, and all 38 suites `✓`, exit 0.

- [ ] **Step 5: Commit** `src/index.js` and `test/trust.mjs`, with the message `fix(auth): a device's 2FA trust is carried by its stored token only, and Logout can forget it`.

### Task 2: Dashboard: the two buttons, the notice and the failure line

**Files:**
- Create: `bytes-website/public/dashboard/device-forget.js`
- Modify:
  - `bytes-website/public/dashboard/modules.js` (import and `Object.assign`)
  - `bytes-website/public/dashboard/index.html`:
    - the menu item after `dd-dark-mode` (~224);
    - the login button after the `.social-login-group` (~45);
    - a `<p id="device-forget-status" role="alert" class="error" hidden>` right after `</header>` (~230).
  - `bytes-website/public/dashboard/main.js`:
    - build the module near the other `make*` calls;
    - call `showForgottenNotice()` at the top of the start-up IIFE (~168);
    - `showDashboard` (~464) sets the menu item's visibility;
    - wire both buttons.
  - `bytes-website/public/dashboard/style.css`: the login button's hover, focus-visible and active states, if the existing `.btn-social` / `.dropdown-item` styles do not already give them.
  - `bytes-website/package.json`: add `node --test scripts/test-device-forget.mjs` to `build`, after `test-dashboard-saves.mjs`.
- Test: `bytes-website/scripts/test-device-forget.mjs`

**Interfaces:**
- **Consumes** Task 1's logout reply.
- **Produces** `makeDeviceForget(page)`. `page` holds `{ document, localStorage, sessionStorage, location, apiFetch, API_BASE, showLoginNotice, loginError, getRole }`. It returns:
  - `hasTrust(): boolean`: whether `bytes_device_trust` is set;
  - `forget(): Promise<boolean>`:
    1. posts `${API_BASE}/api/auth/logout` through `apiFetch`, with `Content-Type: application/json` and body `{ forgetDevice: true, trustToken }`;
    2. returns true only on `res.ok && data.forgotten === true`;
    3. a second call while one is in flight returns the same promise.
  - `wireMenuItem()`: the `#dd-forget-device` click.
    - While waiting: `disabled` and `aria-busy="true"`.
    - **Success:** remove `bytes_device_trust`, `bytes_session_jwt` and `agency_user_role`, set `sessionStorage.device_forgotten = '1'`, then `location.reload()`.
    - **Failure:** show the failure string in `#device-forget-status` (un-hide it), re-enable the item, and focus `#user-avatar-btn`.
  - `wireLoginButton()`: `#login-forget-device`, hidden unless `hasTrust()`.
    - **Success:** remove `bytes_device_trust`, hide the button, `showLoginNotice('Device forgotten', '<notice text>')`.
    - **Failure:** put the failure string in `loginError`.
  - `showForgottenNotice()`: if `sessionStorage.device_forgotten === '1'`, remove it and show the same notice.
  - `syncMenuItem()`: `#dd-forget-device.hidden = !(getRole() === 'admin' && hasTrust())`.

- [ ] **Step 1: Write the failing tests in `scripts/test-device-forget.mjs`** (`node:test`, `assert/strict`). Build the module with stand-ins, the way `test-dashboard-saves.mjs` does (an element factory and a `Map` for storage), and a fake `apiFetch` whose reply each test sets.
  - `forget succeeds only on forgotten: true`: true for `{ ok:true, json:{ success:true, forgotten:true } }`. False for `{ ok:true, json:{ success:true } }`, for `{ ok:false, status:500 }`, and for a rejected promise.
  - `menu success clears the three keys, sets the flag and reloads`
  - `menu failure touches nothing and does not reload`: run it once for each of the three failing replies. The keys stay, there is no reload, and the status element shows the exact failure string and is not hidden.
  - `double click sends once`: two clicks before the reply means `apiFetch` is called once.
  - `the request names the stored token`: the body is `{ forgetDevice:true, trustToken:<stored> }` and the method is POST.
  - `login button success forgets the token and shows the notice`: the notice gets the exact title and text, and the button is hidden.
  - `login button failure keeps the token and says so`
  - `the notice after a reload shows once`: a second `showForgottenNotice()` shows nothing.
  - `the menu item is shown only to an admin holding a token`: four cases, role admin or client, with and without a token.
  - `main.js builds and wires the module`: source checks that `makeDeviceForget({` appears in `main.js` and `showForgottenNotice()` is called inside the start-up IIFE before `sessionGrant` is read. Also that `modules.js` hands over `makeDeviceForget`, the same way `test-dashboard-saves.mjs` checks `makeClientForms`.
  - `index.html carries the exact wording`: the two button labels, plus `id="device-forget-status"` with `role="alert"`.

- [ ] **Step 2: Run and see it fail**

  Run: `cd bytes-website && node --test scripts/test-device-forget.mjs`

  Expected: it fails importing `../public/dashboard/device-forget.js` (the module is not found).

- [ ] **Step 3: Invoke the `frontend-design` skill, then implement.**
  - `device-forget.js`, with the interface above.
  - **The menu item:** `<button class="dropdown-item" id="dd-forget-device" hidden>`, with an icon in the neighbours' style and the exact label.
  - **The login button:** `<button type="button" id="login-forget-device" class="btn btn-social" hidden><span>Forget this device</span></button>`.
  - **The status line:** as listed under Files.
  - **`modules.js`:** the import and the hand-over.
  - **`main.js` wiring:**
    - build the module with `getRole: () => userRole`;
    - call `wireMenuItem()` and `wireLoginButton()` once;
    - call `showForgottenNotice()` first in the IIFE;
    - call `syncMenuItem()` in `showDashboard`.
  - **Menu closing:** the menu-item click must not be swallowed by the document click that closes the menu. That is fine: it closes, and the failure shows outside the menu.

- [ ] **Step 4: Run and see everything pass**

  Run: `node --test scripts/test-device-forget.mjs`, then `npm run build`

  Expected: every test passes, the build exits 0, and its last lines are the `[not-found]` check.

- [ ] **Step 5: Check it in a browser.** Start Vite on 5199 (see the `vite-dashboard-index-path` memory) and stub crm-api with Playwright `ctx.route`. Check these at 390px and 1280px:
  - The menu item shows only for an admin with `bytes_device_trust` set.
  - **Success:** you land on the login screen with the "Device forgotten" notice.
  - **A 500:** you stay signed in, the alert line shows, and focus is on the avatar.
  - **The login button:** it shows only with a token, and a success hides it and shows the notice.

  Take screenshots to `output/playwright/forget-device-*.png`. Stop Vite afterwards.

- [ ] **Step 6: Commit** `device-forget.js`, `modules.js`, `index.html`, `main.js`, `style.css` (if changed), `package.json`, `scripts/test-device-forget.mjs` and the design doc, with the message `feat(dashboard): forget this device, from the avatar menu and the login screen`.

### Task 3: Ship

- [ ] **Step 1:** Run `node test/run.mjs` in crm-api and `npm run build` again. Both exit 0.
- [ ] **Step 2:** Report to the owner and end with exactly: *Should I open a PR and merge it?* Wait for their go.
- [ ] **Step 3:** Push the branch `feat/forget-this-device`, open a PR with `--body-file`, and wait for CI with `gh pr checks <n> --watch`. Give the owner the full-path `gh pr merge` command if the merge is refused.
- [ ] **Step 4:** Watch the deploy run, and offer a live check of `main.js` and `device-forget.js`, which needs the owner's yes.
