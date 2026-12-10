# Deferred minors from Account settings PR 1 and PR 2: Plan (revised after audit)

**Goal:** fix the review minors deferred from PR #175 and PR #177. Each fix is shown by a test that fails first.

**Branch:** `fix/deferred-minors`, from `main` at b09cad1. It ships as one PR.

**Sources:**
- the minors list in `output/pr2-ledger.md` (lines 36-42);
- PR 1's minors M2-M10;
- spec `docs/superpowers/specs/2026-12-09-account-settings-design.md`.

**Owner decisions (2026-12-09):**
- Plan audited before the build.
- The read-only production check is allowed. It was run: 8 users, 0 NULL or blank emails, 0 not lowercase, 0 duplicates by `lower(email)`. The indexes are `sqlite_autoindex_users_1` and `_2` (`social_id`, `email`).
- Migration 0006 may be applied after merge.
- M7 is code only for now: no new Worker secret.
- The owner does the live photo upload after deploy.

**Audit:**
- A fresh Opus reviewer read the first draft against the code: 20 findings, all folded in below.
- The ones I checked first-hand: the reset2fa assertions at lines 198 and 202; the `JWT_SECRET` keys at index.js 897, 1967 and 3386; the drawer send button that is never checked (`twofa-reset.js:46-50`); the fake DOM's `click()` ignoring `disabled`.

## Global constraints
- Server code: `bytes-website/crm-api-worker/src/index.js`, committed as LF. Edit it with Python that keeps whatever line endings the file has.
- Dashboard code: `bytes-website/public/dashboard/`.
- Test commands:
  - Server: `node bytes-website/crm-api-worker/test/run.mjs [suite]`.
  - Dashboard: `cd bytes-website && npm run build`.
- Customer copy has no em dash. Dashboard CSS matches the existing cards.
- Staging and commits:
  - Stage files by name.
  - Run `aramid check --staged` before each commit.
  - Never pass `--no-verify`.
  - Test secrets are low-entropy (`AAAA...`).
- **Migrations never `ALTER TABLE ADD COLUMN`** anything that `ensureAccountSchema` also adds (it would break `migrate:remote` with "duplicate column"). New storage is a new table, made by `CREATE TABLE IF NOT EXISTS` in both places.
- **Any route that uses a lazily made table calls `ensureAccountSchema` before its first use.**

## Review focus (what the tests do not cover)
1. **D1 batch atomicity.** reset2fa's fake `batch` becomes synchronous BEGIN/COMMIT/ROLLBACK on one `DatabaseSync`. That stands in for D1's documented behaviour (a batch is one transaction), which was not checked here.
2. **Waiting for the reset email.** The admin's reset request now waits for Resend, so a slow provider slows the drawer down. That is accepted, because the email is the action.
3. **The unique `lower(email)` index exists only after 0006.** The insert-clash handling (M8) already matters before that, because `users.email` is UNIQUE (0001) and both paths lowercase.
4. **M7 with no `RECOVERY_KEY` set** behaves exactly as today.
5. **Rotating `JWT_SECRET` stays unsafe after M7.** It also keys sessions, sign-up claims (`index.js:897`: a rotation lets a used email or client ID claim again), reset links (1967) and page-view counts (3386). M7 only makes recovery codes survive a rotation.

## Test-harness changes (made in the step that first needs them)
- **reset2fa.mjs:**
  - `prep` keeps `sql` and `args` on the statement and gains client2fa's one-shot `interpose` hook (`{ match, fn }`, run before a matching statement).
  - `batch` runs every statement synchronously inside `BEGIN` ... `COMMIT`, with `ROLLBACK` and a rethrow on any throw. The hook also runs for statements inside a batch.
  - A second admin (`ops@bytesfx.test`, already in its `ADMIN_EMAILS`) gets a users row and its own `user_2fa` secret.
- **account.mjs:** the same `interpose` hook.
- **test-account-page.mjs:** `page()` gains an option to skip `render()`.

---

## PR 2 minors

### P1. A client with an old KV-only secret gets 429 forever
- **Fix:** `clientCodeSlot` calls `ensureTwoFactorRow(c.env, userId)` first.
- **Test (`client2fa`):**
  - Delete user 9's `user_2fa` row, set `totp:secret:9`, and sign in by email link.
  - A wrong code gets 401, not 429.
  - The right code issues the session, and the secret moves to D1.

### P2. Deleting a client resets the "remembered devices" cut-off (defence in depth)
- **The harm:** `trustFor` only counts when 2FA is on (`index.js:538`), and turning 2FA on always sets a fresh epoch. So the real harm is a false "This device: Remembered" on `device-status` for a released address that signs up again.
- **Fix:**
  - `twoFactorCleared` counts owners whose `readTwoFactor(...).enabled` was true, so KV-only owners count too.
  - Instead of `DELETE FROM user_2fa`, upsert the row as cleared: secret NULL, enabled 0, recovery `[]`, `epoch = now`, `last_step` and every counter 0.
- **Tests (`reset2fa`):**
  - The assertions at lines 198 and 202 change from "no row" to "the row has `enabled = 0`, no secret, `epoch >= the deletion time`".
  - `twoFactorCleared` is unchanged in meaning.
  - New: a trust token made before the deletion, checked with a fresh session, shows not remembered on `device-status`.

### P3, P4 and P5. The reset request: one transaction, an exact cap, and the email before the link goes live
- **Fix (`POST /api/admin/clients/:id/2fa-reset`):**
  1. The refusals before `inAppCheck` stay: none with 2FA gives 409, and the early cap check gives 429. Both now ignore `status = 'unsent'` rows.
  2. **One batch** inserts each owner's new row as `status = 'sending'`:
     - The statement is `INSERT ... SELECT ... WHERE <cap>`.
     - `<cap>` = `(SELECT COUNT(DISTINCT created_at) FROM twofa_resets WHERE client_id = ? AND created_at > now-DAY AND status <> 'unsent' AND token_hash NOT IN (<this request's hashes>)) < 3`.
     - The request's own rows are left out by hash, so two requests in the same millisecond cannot both slip past.
     - No owner's earlier pending link is touched yet. A `sending` row is not `pending`, so the one-pending index cannot clash.
     - The first INSERT reports `changes = 0`: reply 429, nothing changed.
     - The batch throws: reply 500 "Could not send the reset request. Try again.", nothing changed, nothing mailed.
  3. **The emails, awaited**, one per owner.
  4. **One batch per owner whose email was sent:**
     - `UPDATE ... SET status = 'replaced', decided_at = now WHERE client_id = ? AND user_id = ? AND status = 'pending'` replaces the old link;
     - then `UPDATE ... SET status = 'pending' WHERE token_hash = ? AND status = 'sending'` makes the new one live.
  5. **An owner whose email failed:** `UPDATE ... SET status = 'unsent', decided_at = now WHERE token_hash = ? AND status = 'sending'`. Their earlier link still works.
  6. **The reply:**
     - none sent: 502 "The email could not be sent. Nothing was changed. Try again.";
     - otherwise `{ success, status: 'pending', owners, sent }`.
- **Fix (dashboard `send`):**
  - `sent = r.data.sent ?? r.data.owners`.
  - When `sent < owners`, show "Sent to {sent} of {owners} owners. The other email could not be sent; try again later." Otherwise show the current message.
  - `client.reset` becomes pending only when `sent > 0`.
- **Tests (`reset2fa`), each failing today:**
  - Two requests at once, from boss and ops (separate secrets), at 2 requests today: exactly one gets 200 and the other 429. There are 3 distinct request times.
  - One request at 2 today with two owners: both owners get pending rows.
  - A fault inside the batch on owner 2's insert (via interpose): 500, no new rows, no email sent, and owner 1's old pending link still `pending`.
  - The mail service fails for every owner: 502, the new rows are `unsent`, and the old pending link still works on `/api/2fa-reset/check`. Today the link is replaced and the reply is 200.
  - Two requests fail by mail, then a third, fourth and fifth are allowed until 3 have gone out. Unsent requests do not count.
- **Test (`test-twofa-reset`):** a reply of `{ sent: 1, owners: 2 }` shows the partial message, and a reply with no `sent` shows "Sent".

### P6. The drawer shows a stale "Reset approved"
- **Fix (admin list):** take each client's newest row first, by `created_at`, then status priority `pending > approved > declined > expired > replaced > unsent`. Then:
  - drop it when it is `approved` and the client's 2FA is on;
  - `replaced`, `unsent` and `sending` are never attached.
- **Test (`reset2fa`):** approve, then turn 2FA on again; the entry has `reset === undefined`. Also: two owners in one request, one approved and one pending, shows `pending`.

### P7. The code box wording, Enter, and one request per press
- **Fix (`account.js`):**
  - `askCode` sets `#acc-2fa-code-submit`'s text: "Turn off" or "Get new codes".
  - The code-box submit and `replaceConfirm` gain the same guard `enableConfirm` has: `if (button.disabled) return; button.disabled = true; ... finally false`.
  - Enter in `#acc-2fa-code`, `#acc-enable-code` and `#acc-replace-new` calls the button's handler.
- **Fix (`twofa-reset.js`):**
  - `send` starts with `if (button.disabled) return;`.
  - Enter in `#mc-2fa-code` sends.
- **Tests:**
  - `test-account-page`: the off box's button reads "Turn off". Enter twice on the off box while it is busy sends one request (fails today: there is no guard). Enter in the turn-on code sends one request.
  - `test-twofa-reset`: Enter sends, and a second Enter while busy sends nothing more.

## PR 1 minors

### M2. A page that never rendered says "Could not save" though it saved
- **Fix:** `saveName`, `uploadPhoto` and `removePhoto` use `me = { ...(me || {}), ... }`. `showCodes` and `enableConfirm` guard `me?.twoFactor`.
- **Test (`test-account-page`, no-render option):** a 200 name save shows "Saved" with no error, and a 200 photo upload shows no error.

### M3. The KV-to-D1 move: the loser of a double use is told "used"
- **Today:** the loser gets `null` (`index.js:3178`), which counts as a wrong code.
- **Test (`client2fa`):** interpose the competing move just before the loser's INSERT. The loser returns `'used'` (fails today: `null`).
- **Fix:** when the move reports `changes = 0`, re-read the row. If it has the same secret, `enabled = 1`, the same epoch and `last_step >= step`, return `'used'`; otherwise `null`.

### M3b (added by the audit). Two different recovery codes at once: the second is wrongly "wrong"
- **Today:** both read the same `recovery_json`, so the second conditional update changes 0 rows and returns `null` (`index.js:3194-3196`).
- **Fix:** on `changes = 0`, re-read and retry once while the hash is still in the list.
- **Test (`client2fa`):** interpose spending code A just before code B's update. B returns `'recovery'` (fails today: `null`).

### M5. Photo upload: orphaned files and a soft hourly limit
- **Fix (`PUT /api/account/photo`):**
  - `ensureAccountSchema` moves to the top, before the limiter.
  - **The limiter:**
    - a new table `avatar_uploads (user_id INTEGER PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL)`, made in `ensureAccountSchema` and 0006;
    - one upsert `... ON CONFLICT DO UPDATE SET ... WHERE window_start <= now-HOUR OR n < 20 RETURNING n`;
    - no row back means 429.
  - **The picture update:**
    - `UPDATE users SET picture = ?, picture_locked = 1 WHERE id = ? AND picture IS ?`, binding `before?.picture ?? null`;
    - on `changes = 0`, re-read and retry, at most 3 times;
    - when the retries run out, or the update throws: delete the new object and reply 409 "Your photo changed at the same moment. Try again." or 500 "Could not save your photo. Try again.".
- **Fix (`DELETE /api/account/photo`):** the same conditional update, so it deletes only what it actually cleared.
- **Fix (OAuth profile refresh, `index.js:2299`):** when it replaces a picture that `avatarKeyOf` recognises (after "use my Google photo"), it deletes that `avatars/` object.
- **Ruling:** the client DELETE's read-then-clear stays. It is an admin action, and a race with the owner's own upload is accepted.
- **Tests (`account`):**
  - A new user sends 21 uploads at once: exactly 20 succeed (today all 21 can).
  - Two uploads at once (interposed) leave one `avatars/` object, the one `users.picture` names.
  - `failNext` on the update leaves no new object.
  - "Use my Google photo" followed by a Google sign-in deletes the old `avatars/` object.

### M7. Rotating `JWT_SECRET` voids every recovery code (code only)
- **Fix:**
  - New codes use `env.RECOVERY_KEY || env.JWT_SECRET`.
  - `acceptCode` checks a code under both, spending whichever matches.
  - `recoveryHash(env, norm)` in the internals keeps the primary key.
- **Tests (copy of `env`):**
  - With `RECOVERY_KEY` set, an old code still works and new codes use the new key.
  - After `JWT_SECRET` changes, codes made under `RECOVERY_KEY` still work.
- **Owner note:** this does not make a `JWT_SECRET` rotation safe (see review focus 5).

### M8. A clash when two sign-ups race, and a guard index
- **Fix:**
  - In `userForEmail` and the OAuth insert, a failed insert re-selects by `lower(email)` (OAuth: also by `social_id` + provider) and uses that row. A second failure is rethrown.
  - Migration `0006_minors.sql`:
    - `CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email)) WHERE email IS NOT NULL AND email <> ''`;
    - `CREATE TABLE IF NOT EXISTS avatar_uploads ...`.
  - The index is created in the migration only.
- **Tests:**
  - `client2fa`: interpose a same-address row before `userForEmail`'s insert. It returns that id and does not throw (today it throws UNIQUE).
  - `account`: the same for the OAuth callback, using the new interpose hook.
  - Applying 0006's SQL to a harness DB makes a mixed-case duplicate insert fail.

### M9. An old tab during the PR 1 deploy dropped first-setup codes: no code change (a ruling)
- **Why:** the moment has passed. Anyone affected sees "N codes left" and can make new codes with a current authenticator code.
- **Optional evidence:** a read-only query for admins whose `user_2fa.epoch` falls in the PR 1 deploy window. That needs the owner's yes.

### M10. A real upload through the Workers runtime (local)
- **Setup:**
  - `wrangler dev` on `crm-api-worker` (local by default) with `--var JWT_SECRET:<test value>`.
  - A local D1 from `migrate:local` (0001-0006), with a seeded users row.
  - A session JWT signed by the built `signJWT`, with no `sessionId`, or with `active_session:<id>` seeded in local KV.
  - The `LLM` service-binding warning is expected.
- **Checks:**
  - a small PNG `PUT` returns 200;
  - `GET /api/avatar/:id` returns the same bytes as `image/png`;
  - a `Content-Length` over 2 MB returns 413;
  - no length returns 411.

## Not fixed (rulings)
- **The client list's `twoFactorOn` reads D1 only (`index.js:1435`), so a KV-only owner shows "Off".** It is the same population as P1 and unreachable: client 2FA has only ever been written to D1. If wrong, such a client's drawer hides the reset button.

## Order
1. P1.
2. P2.
3. The reset2fa harness, then P3-P5.
4. P6.
5. M3, then M3b.
6. M7.
7. M8 and 0006.
8. M5.
9. M2 and P7 (dashboard).
10. The full server suites and `npm run build`.
11. M10.
12. A fresh whole-branch review.

## After merge (production)
- `npm run migrate:remote` applies 0006 (the owner said yes).
- Check the index and the table.
- The owner's live photo test.
