# Open minors: implementation plan

**Goal:** close every item still open after #178 and #179 (owner 2026-12-10: "deal with them all").

**Branch:** `fix/open-minors` from `main` (fef0523). One PR.

**Audit (2026-12-10):** a fresh Opus reviewer found 2 Critical, 5 Important and several Minor. All are folded in below. The key facts were re-checked first-hand: item 2 was missing; P6 at reset2fa.mjs:293-298; `users` has no role column (0001_init.sql:67-75); `/dashboard/*` is `no-store`; the setup link lasts 600 s (index.js:2478-2482).

## Global constraints
- Test first for every code change: watch it fail, then pass.
- Stage files by name; run `aramid check --staged` before each commit; never `--no-verify`.
- No em dash in customer copy.
- New CSS only extends existing rules (item 10 adds one selector to `.form-group label`), so it matches the existing cards.
- Every production request needs the owner's yes (item 11).

## Server (`bytes-website/crm-api-worker/src/index.js`)

### 1. "Sent" counted when the link could not go live (2055-2064)
- **Problem:** if the client is deleted while its reset email is out, the email goes but its link row is gone. The live-link update changes nothing, yet the admin is told "Sent".
- **Fix:**
  - The link counts as live only if the batch's second statement changed exactly one row.
  - The first statement (mark this owner's older link 'replaced') gets `AND EXISTS (SELECT 1 FROM twofa_resets WHERE token_hash = ? AND status = 'sending')`, so it does nothing when the new row is gone. It is not reordered, because the unique pending index forbids that.
  - When no link went live because the rows were gone, the reply is 404 "This client no longer exists." rather than the "email could not be sent" 502, because the email did go.
- **Test (reset2fa.mjs, last, on its own client):** use the one-shot hook on the `SET status = 'pending' WHERE token_hash` statement to delete that client's rows first. Expect 404 with that message. Today the reply is 200.

### 2. "The other email" is wrong when two or more fail (twofa-reset.js:66-68)
- **Fix:** with `failed = owners - sent`, the reply reads "Sent to {sent} of {owners} owners. The other email could not be sent; try again later." when one failed, and "…The other {failed} emails could not be sent; try again later." otherwise.
- **Test (test-twofa-reset.mjs):** 3 owners, 1 sent: "The other 2 emails". Today it says "The other email".

### 4. A split decision shows nothing in the client list (1446-1468)
- **Problem:** in one request, owner A approves and owner B declines. B's 2FA stays on, so the client's 2FA shows On and the approval is dropped. The approval also outranked the decline, so nothing is shown, and the decline is the security signal ("I didn't ask for this").
- **Fix:**
  1. Find each client's newest request first, over every shown status.
  2. Within that request, leave out approvals while the client's 2FA is on, as today.
  3. Rank what is left: pending > declined > approved > expired.
  4. If nothing is left, show nothing.
- **Result:** the split case shows "Reset declined". P6 (both approved, then 2FA back on) still shows nothing, so it is unchanged. A single owner's older decline is never shown in place of a newer approval.
- **Tests (reset2fa.mjs):**
  - a split request shows "declined" (today: nothing);
  - one owner declined Monday, approved Tuesday, then turned 2FA on: nothing is shown. This guards against the stale-decline trap; it passes today, so it is kept as a guard, not as a RED.

### 5. A save for an account that no longer exists (2145-2151, 2165-2173, 2207, 2223)
- **Reachability:** nothing in the code deletes a user row, and `requireAuth` doesn't check that the user exists, so only a manual database edit reaches this.
- **Fix:**
  - `setPicture` reads the row itself and returns `false` when it is missing. A missing row and a NULL photo are no longer the same thing.
  - Upload checks `false` before anything else and deletes its new photo; Remove photo checks it too. `PUT /api/account/profile` checks `meta.changes`.
  - All three answer 404 "This account no longer exists. Sign in again." Signing in recreates the row.
- **Tests (account.mjs):** delete the user row, then upload, remove and rename. Expect 404 with that message, and nothing left in R2. Today: 409, 409 and 200.

### 3. The "two uploads at once at 19" test checks only the one-after-another case (account.mjs ~380-397)
- **Fix (test only):** replace the dead KV barrier with what the code relies on. Count the statements that touch `avatar_uploads` during one upload, excluding CREATE, and expect exactly 1, so the limit is one atomic statement. The test is renamed to say this.
- **Proof it can fail:** split the statement into SELECT + UPDATE once, watch the count fail, then restore it.

## Dashboard

### 6. The reset drawer tells clients apart by object, not by id (twofa-reset.js:54-87)
- **Fix:**
  - Compare `client?.clientId` with the request's client id, and write the pending state to the current `client`.
  - An in-flight set of client ids: `show()` sets Send to `disabled = inFlight.has(c.clientId)`, and `finally` re-enables it only when that client is open. This stops a second request (and a second code spent) for a client whose first one is still out.
- **Tests (test-twofa-reset.mjs):**
  - reopen the same client as a new object while the request is out: "Sent" lands (today: dropped);
  - Send stays disabled after that reopen until the reply (with only the id fix, a second request could go).

### 7. The locked "Powered by" switch tells screen readers it is not disabled (main.js:2086)
- **Fix:** `brandingEl.setAttribute('aria-disabled', String(locked))`.
- **Test (test-dashboard-saves.mjs):** a source-text check in the style of that file's aria-pressed regex. `main.js` sets `aria-disabled` with `String(locked)` and no longer uses `toggleAttribute('aria-disabled'`. No harness runs `populateChatbotSettings`.

### 8. The settings test's attribute checks could be fooled (test-settings-labels.mjs:17, 21, 43)
- **Fix:** `(?:^|\s)` instead of `\b` in `tagOf`'s `id=`, `attr`'s `name=` and the `for=` count.
- **Proof:** a self-test feeds `data-maxlength="80"` and `data-id="x"` and expects no match. It fails with the old matchers and passes with the new ones.

### 9. A long paste is cut without a message: the owner's choice
- **A (recommended):** a quiet `.cb-hint` line under the box, shown only while the box is full:
  - "Company names can be up to 80 characters." on `settings-company-name`, `site-company-name` and `config-company-name`;
  - "Bot names can be up to 40 characters." on `settings-wl-name` and `config-widget-name`;
  - "Names can be up to 80 characters." on `acc-name` and `site-mail-from-name`.
  It is updated on `input` and on `focus`. Typing at the limit fires no `input` event, and values filled in by code fire none either, so `focus` catches a name saved at full length. One small helper is shared by all of them.
- **B:** a live "42 / 80" counter on each box.
- **C:** leave as it is.
- **Test (A):** a page test that a full box shows its line and a shorter one hides it, on input and on focus.
- **Owner's choice (2026-12-19):** A. As built, the line stays while the box is full, also after the box is left: a first version took it away on leaving, and the branch review measured that this moves the page up under the next click, so a press on Save was lost. A value the page fills in later sends no event, so the lines are cleared when another view or a client's drawer opens. The number comes from the box's own `maxlength`.

### 10. "Bot Mode" and "AI Model" are labels attached to nothing (index.html:748, 756)
- **Fix:** make each a `<p class="field-label">`, and add `.form-group .field-label` to the `.form-group label` rule (style.css:774). There is no other rule for these labels in light mode or any media query, and no JS reads them.
- **Tests:**
  - test-settings-labels.mjs: no `<label>` on the card is without a `for` or a control inside it;
  - browser: the card is pixel-identical against `main` at 1280 and 390 px, in dark and light mode, with `#settings-llm-group` forced visible.

## Production check (needs the owner's yes)

### 11. M9: did anyone set up 2FA from an old tab during the PR 1 deploy?
- **The window is short.** Setup starts from a sign-in link that lasts 600 s, and dashboard pages are never cached. The PR 1 deploy ran 15:47:32-15:49:17 UTC on 2026-12-09 (checked with `gh run list`), so only setups between 15:47 and about 16:05 UTC that day could be affected.
- **The query:** read-only, on chatbot-db. It lists users with 2FA on whose `user_2fa.epoch` (milliseconds) falls in that window, with their email and the number of recovery codes left. `users` has no role column, so I match the emails against the admin list in config.
- **What it tells us:** a result is a candidate, not a confirmed case. A full set of codes doesn't prove they were never seen. I'd tell the owner who, if anyone, so that person can make new codes. Nothing is changed.
- **Run 2026-12-19 (owner: "Yes, run it"):** no account set up 2FA in the window (1796831220000 to 1796832300000 ms). Nothing was written.

## Checks and finish
- All server suites, `npm run build`, and the browser checks for items 9 and 10.
- One fresh review of the branch, then the report and the merge question.

## Not in scope
- The rulings recorded in #178 that carry a cost if wrong, for example no timeout on the reset email and the admin-delete photo race. They were accepted, not left open.
