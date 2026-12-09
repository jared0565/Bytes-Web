# Account settings, with optional 2FA for clients: design

Date: 2026-12-09. Size: a project, built as two PRs (see "Delivery"). Status: **approved by the owner on 2026-12-09** ("the design is approved").

**Revision history:**
- Revised after a builder check (4 questions, settled as "Builder-check call").
- Revised again after an independent audit (4 critical and 10 important findings, folded in and marked "Audit").

## Why

The avatar menu's "Profile Settings" opens the Chatbot page's business settings (company name, branding, chatbot behaviour). It is not a profile. The owner, in their words: "This option must only include settings specifically to the user's information not to the system's. I want you to research this according to industry standards and redesign the Profile Setting path." And: "The 2FA for client is optional, this must be a part of their security settings."

Industry convention (GitHub, Linear, Slack, Notion; there is no formal standard) splits settings in two:
- **your account:** profile, security and preferences, always visible to you;
- **the workspace:** company, branding and billing, often admin-only.

The two are kept visibly apart. OWASP asks for a fresh proof of identity before sensitive account changes.

## Owner decisions (quoted)

- Scope: "B, go with your pick". That is Profile, Security and Preferences. Changing the email and deleting the account are out.
- Client 2FA is optional and lives in Security.
- "1a 2a 3a":
  - **(1a)** recovery = 10 one-time recovery codes **and** an admin "Reset 2FA" in Manage Clients, which the client approves or declines through a link sent to their registered email;
  - **(2a)** for clients, 5 wrong codes end that sign-in attempt and pause it for 15 minutes;
  - **(3a)** admins get the same Security section and recovery codes, and admin 2FA stays required.

## Goals

- The avatar menu item opens a page holding only the signed-in person's own information and settings.
- People can change their name and photo, and the change survives their next Google or LinkedIn sign-in.
- A client can turn 2FA on and off from Security. Once it is on, **every** way a client session is issued asks for the code unless the device is remembered. That covers Google, LinkedIn, the emailed link and the end of a sign-up.
- Nobody with 2FA is locked out for good: recovery codes first, then an admin reset (clients). Admins can replace their own authenticator; the Cloudflare hand-edit is only the last resort.
- Clients keep an obvious way to their business settings.

## Non-goals

- Changing the email address, or deleting the account (option C).
- A list of remembered devices or sessions on other computers. The server keeps no per-user index, and one session is live at a time anyway.
- Passkeys, SMS or email codes as a second factor. 2FA stays an authenticator app (TOTP).
- The legacy admin-key login (`?key=1`, the global `totp:secret`). It stays as it is.
- Moving or redesigning the business settings themselves.

## Anti-goals

- Anything on the Account page that changes the business, the chatbot or the plan.
- A client locked out of their business with no way back.
- Someone holding a stolen session being able to switch 2FA off, or replace or add their own authenticator.
- Any route that issues a session while skipping a 2FA that is on.
- A recovery code or 2FA secret that is readable again after it is first shown.
- The page saying something saved, or that a device is remembered, when it is not.

## Approaches

1. **A new "Account settings" page inside the dashboard,** a view like Leads or Chatbot, opened from the avatar menu. *Chosen.* There is room for three sections, it works on a phone, and it matches the other views.
2. A dialog over the current page. Cramped for three sections, and poor on a phone.
3. Separate avatar-menu items per part. That scatters the settings again, which is the problem being fixed.

## Delivery

Two PRs, each deployable on its own:
- **PR 1, the Account page:**
  - one identity per email;
  - Profile;
  - Security, showing today's state (admin 2FA, recovery codes for admins, replace authenticator, this device);
  - Preferences;
  - the avatar menu and the cog.
- **PR 2, client 2FA:** turn on and off, the code at every client sign-in, recovery at sign-in, admin reset, the pauses and the emails.

## The page

```
Account settings
┌ Profile ─────────────────────────────────────────────┐
│ (photo)  [Upload photo]  [Remove photo]               │
│ Name     [ Bea Boss                 ]  [Save]           │
│ Email    boss@bytesfx.test                              │
│          Your email is how you sign in. It can't be     │
│          changed here.                                  │
├ Security ────────────────────────────────────────────┤
│ Ways to sign in   Google or LinkedIn with this email,   │
│                   or a sign-in link sent to it          │
│ Two-factor auth   On · 7 recovery codes left            │
│                   [New recovery codes]                  │
│                   [Replace authenticator]  [Turn off]   │
│ This device       Remembered for 2FA                    │
│                   [Forget this device and log out]      │
│ Sessions          You can be signed in on one device    │
│                   at a time. Signing in elsewhere logs  │
│                   you out here.                         │
├ Preferences ─────────────────────────────────────────┤
│ Theme (this device)   ( Dark | Light )                  │
└──────────────────────────────────────────────────────┘
```

- **Name:**
  - 1 to 80 characters, trimmed, with no control, zero-width or bidi-override characters.
  - "Save" is disabled until the name changes. It says "Saved" only after the server answers OK; otherwise the server's error shows under the field. The avatar and the menu header update on success.
  - It is rendered with `textContent` only, and HTML-escaped in any email.
  - A "Use my name from Google/LinkedIn" link clears the lock. The provider's name returns at the next sign-in.
- **Photo (Audit I10):**
  - The browser downscales the chosen image to at most 512 px and re-encodes it as WebP (or JPEG) before upload. That strips location data, and a large phone photo then fits.
  - Input: any JPG, PNG or WebP up to 15 MB on the device.
  - "Remove photo" switches to initials. A "Use my Google/LinkedIn photo" link clears the lock, and the photo returns at the next sign-in.
- **Email:** read-only.
- **Two-factor auth:**
  - A client with it off sees "Off" and [Turn on].
  - An admin sees "On (required for admins)", with no [Turn off].
  - Anyone with 2FA on but no recovery codes (every admin today) sees "No recovery codes yet" and [Create recovery codes].
- **This device (Audit I8):** shown only when the server confirms that this browser's stored trust token is a current trust **for the signed-in user**. It uses the existing device-forget.js flow and its wording.
- **Theme:** the existing switch, stored per device as now. The Dark Mode shortcut stays in the avatar menu.
- **Legacy admin-key session (no user record):** "This sign-in has no account profile." and only Preferences.
- **Admins** used to reach their own agency chatbot settings from this menu item. Those now live only on the Chatbot page; the release note says so.

## Avatar menu and the business-settings door

- The menu item is renamed from "Profile Settings" to **"Account settings"** and opens the new page.
- The rest of the menu stays: the name and email header, Upgrade Plan, Dark Mode, and "Forget this device and log out". The last item is shown to anyone whose stored trust is confirmed current for them (as "This device" above).
- **Keyboard (audit finding 6, Audit minor):** the disclosure pattern.
  - `aria-expanded` is kept in step on the avatar button (no `aria-haspopup="menu"`, which promises arrow keys).
  - The items are reached with Tab.
  - Escape closes the menu and returns focus to the button.
- **Sidebar cog:** shown to clients too. For a client it opens the Chatbot page's settings card (the existing `openSettings` branch), with the tooltip "Business settings". For an admin it still opens the Bytes website settings.

## One identity per email (Audit C1)

- Provider emails are stored as the provider sends them, and SQLite compares case-sensitively. So "Bea@Shop.com" (LinkedIn) and "bea@shop.com" (emailed link) can become two `users` rows for one person. 2FA turned on under one row would then be skipped through the other.
- From now on, every `users` lookup and insert uses `lower(trim(email))`. That covers the OAuth callback, `userForEmail`, client deletion and Manage Clients.
- A client sign-in (any route) takes its user id from `userForEmail(<email_client address>)`, never from a provider-specific row.
- **Production check, run 2026-12-09 with the owner's yes** (read-only, `chatbot-db`): 8 users, **0** case-duplicate groups, **0** emails not already lowercase. No data fix is needed. The migration still lowercases emails, as a safety net.
- **Hazard:** `package.json` `migrate:remote` names `crm-database`, but the worker's D1 binding is `chatbot-db`. Migration 0004 must be applied to `chatbot-db`.

## Profile on the server

- **Migration `0004`:**
  - `users` gains `name_locked INTEGER NOT NULL DEFAULT 0` and `picture_locked INTEGER NOT NULL DEFAULT 0`;
  - creates `user_2fa` (see "Storage");
  - lowercases `users.email`.
- **The deploy applies no migrations,** so the worker also ensures the columns and the table lazily, the way the existing `ensure*Columns` helpers do. The callback's refresh UPDATE calls that first and is non-fatal: a schema problem cannot block a sign-in. *Builder-check call, corrected by audit.*
- **Provider sign-in refresh (OAuth callback):** updates `name` only when `name_locked = 0`, and `picture` only when `picture_locked = 0`, with the current "only if the provider sent one" rule kept.
- **`PUT /api/account/profile` `{ name }`:** requireAuth and a user record. It validates the name, sets it and `name_locked = 1`. `{ resetName: true }` sets `name_locked = 0`. It uses PUT because the CORS allow-list has no PATCH (Audit C2).
- **`PUT /api/account/photo`:** the raw image body.
  - It reads `Content-Length` first, refusing a request over 2 MB or with no length.
  - It requires `env.FILES`.
  - It checks the magic bytes: JPG, PNG or WebP only. The stored type is the sniffed one, never the uploader's header.
  - It stores the image in R2 under `avatars/<uuid>`, sets `picture` to the public URL and `picture_locked = 1`, then deletes the previous `avatars/` object.
  - It is limited to 20 uploads an hour per user.
- **`DELETE /api/account/photo`:** `picture = ''`, `picture_locked = 1`, and the object is deleted. `{ resetPhoto: true }` on the profile route sets `picture_locked = 0`.
- **`GET /api/avatar/:id`:** public, because an `<img>` cannot send the Bearer header and iOS blocks the cross-site cookie. The id is an unguessable UUID. It serves only `avatars/<uuid>` keys, with:
  - `Cross-Origin-Resource-Policy: cross-origin` (secure headers block cross-site images by default: Audit C3);
  - `X-Content-Type-Options: nosniff`;
  - `Content-Security-Policy: default-src 'none'; sandbox`;
  - `Cache-Control: public, max-age=3600`, so a deleted photo stops being served within the hour.
- **`/api/auth/me`** stays the source for the page. It also returns:
  - `twoFactor: { enabled, required, recoveryLeft }`;
  - `signInEmail`;
  - `hasProfile`, which is false for a legacy key session.
- **`POST /api/account/device-status` `{ trustToken }`** replies `{ trustedForMe }`: whether that trust exists, is current under the epoch, and names the signed-in user (Audit I8).
- The new routes live under `/api/account/`. A GET under `/api/auth/<one segment>` would be caught by `/api/auth/:provider`.

## Two-factor auth

**Storage (builder-check call, extended by audit):**
- D1 table `user_2fa`, one row per user:
  - `user_id INTEGER PRIMARY KEY`, `secret TEXT`, `enabled INTEGER`;
  - `recovery_json TEXT`, holding HMAC-SHA-256 hashes keyed with a server secret (as `emailClaimValue` does), not plain SHA-256;
  - `epoch INTEGER`, `last_step INTEGER`;
  - `signin_fails INTEGER`, `signin_paused_until INTEGER`, `pause_level INTEGER`;
  - `inapp_fails INTEGER`, `inapp_paused_until INTEGER`.
- D1, not KV, because KV can serve a stale read for about 60 seconds at another edge. With D1, "on", "off", "used" and "forgotten" take effect everywhere at once, and counters increase atomically (`UPDATE … SET signin_fails = signin_fails + 1 … RETURNING`).
- **Existing admin secrets in KV (`totp:secret:<id>`):** read as a fallback when there is no D1 row. They are copied into `user_2fa` at the first successful code and then deleted from KV.
- **Replay:** a code is accepted only for a time step after `last_step` (Audit minor).

**Recovery codes:**
- 10 codes in the form `xxxx-xxxx`, from a 32-character alphabet without look-alikes. They are accepted with or without the hyphen, in any case.
- They are shown once: when 2FA is turned on, when an admin first sets it up (the setup screen gets a codes step before the dashboard; Audit I9), by [Create recovery codes], and by [New recovery codes], which replaces them all.
- The page offers "Copy" and "Download .txt".
- A code is spent with a conditional update, so two simultaneous uses cannot both succeed.
- Wrong recovery codes count toward the same limits as wrong 6-digit codes.

**Turning it on (client, from Security):**
1. It is **refused if 2FA is already on** (Audit I2).
2. It needs a sign-in within the last 15 minutes (JWT `iat`). Otherwise the page says "For your security, sign in again to turn on two-factor authentication." and offers a button that logs out. The return to Account settings is kept in `sessionStorage`, so it survives every sign-in route, the emailed link included.
3. The page shows the QR code (drawn in the browser, as now), the setup key, and on a phone a tappable `otpauth:` link.
4. The person enters a code. The server re-checks that 2FA is still off, saves the secret, sets `enabled = 1` and a new epoch, and returns the recovery codes once.

**Turning it off (clients only):** needs a current code or a recovery code. It clears the secret and the recovery codes, sets `enabled = 0`, and bumps the epoch.

**Replace authenticator (anyone with 2FA; Audit I7):**
- It needs a recent sign-in plus a current code or recovery code.
- It shows a new QR code. Confirming a code from the new app replaces the secret, bumps the epoch and creates new recovery codes.

**New or create recovery codes:** needs a current code.

**Codes typed while signed in** (turn off, replace, new codes, the admin's reset confirm) count toward `inapp_fails`. 5 wrong codes disable those actions for 15 minutes. That counter is separate from sign-in, so a stolen session can neither guess without limit nor pause the owner's sign-in. *Builder-check call.*

**Every route that issues a client session checks 2FA:**
- **Google/LinkedIn (callback, client branch):** once the client is known, the user id comes from the client's email. If `user_2fa.enabled`, the device-trust check runs (the bypass record, as for admins). Otherwise a `pending_2fa` record (`purpose: 'verify'`, role `client`, client id) is written and the page goes to `step=verify-2fa`.
- **Emailed link (`/api/auth/email-signin`):** the body may carry the page's stored `trustToken`. A current trust for this user gets the session grant as now. Otherwise the reply is `{ step: 'verify-2fa', pid }`.
  - signin-link.js routes that reply to the code screen. Today it would read it as "expired" after the link is already spent (Audit I9).
- **End of a sign-up (`/api/register-session`, Audit I5):** if the user already has 2FA on (a reused row), no grant is issued, and the page goes to the sign-in screen.
- **`/api/auth/totp/user-verify`:**
  - It issues the session from the role and client id in the pending record. **A record without a role is refused**, and an admin session is issued only if the record's email is still in `ADMIN_EMAILS` (Audit I1). Records last 10 minutes, so this costs at most one repeat sign-in at deploy time.
  - A client session checks `clientLive` first.
  - It accepts a recovery code. "Use a recovery code" swaps the input's `maxlength` and `inputmode`.
- `/api/auth/totp/user-enable` (admin first setup) writes the role the same way and returns recovery codes.

**Wrong codes at sign-in, clients (2a, extended by audit I3):**
- 5 wrong codes end that pending sign-in, and 5 in a row for that user pause code entry for 15 minutes.
- Each further pause without a success in between is longer: 15 minutes, 1 hour, 4 hours, then 24 hours. A success resets the level. This keeps the owner's 15-minute first pause and makes slow guessing impractical: a flat 15 minutes would give a determined guesser about a 40% chance in a year.
- Each pause emails the account.
- The pause blocks **code entry only**. A remembered device, or a sign-in for which 2FA is off, is not blocked, so someone holding only the first factor cannot keep the real owner out. *Builder-check call.*
- The page shows the server's own message, not today's hard-coded "locked for 24 hours".
- Admins keep today's rules (3 per sign-in; 3 → 24-hour lock).

**Remembered devices (Audit C4):**
- `device:<token>` keeps its value `String(userId)`, so every current reader and old record still works. The issue time goes in KV metadata (`put(…, { metadata: { at } })`, read with `getWithMetadata`).
- A trust counts only if `at` is after the user's epoch. A record with no metadata counts as `at = 0`, which passes while the user has no epoch.
- So turning 2FA off, a reset, a replacement, or turning it on again ends every remembered device for that user, although the server cannot list them.
- The readers updated together: device-bypass, the callback, email-signin, device-status, and logout's forget.
- The "Don't ask for 2FA on this device for 30 days" box and "Forget this device" now work for clients too. The login notice says "your next sign-in will ask for your 2FA code" only when that is true.

**Admin reset for a client (Manage Clients):**
- A "Reset 2FA" action on a client whose owner has 2FA (every owner of that client, normally one).
- The confirm step asks for the admin's own current code. A legacy admin-key session is refused: "Sign in with your Google account to reset 2FA." *Builder-check call.*
- **The client approves it by email.** The owner, quoted: "When resetting client's 2FA, I prefer sending an email to the client's registered email with a link for the client to actually approve it or not. This will also serve a a double check for the client themselves."
  1. **The admin asks.** Manage Clients → "Reset 2FA" → the admin's own code. Nothing is reset yet. The server emails the client's registered address (the owner email the client signed up with) a single-use link, valid for 24 hours. One request can be pending per client; asking again replaces it and voids the old link.
  2. **The client decides.** The link opens a page on the dashboard site that says who asked and when, with two buttons: **"Approve reset"** and **"I didn't ask for this"**.
     - Nothing happens on merely opening the link: mail scanners open links on their own. The choice is a button press (a POST carrying the link token), and it works on any device without signing in.
  3. **Approve:**
     - It clears the owner's 2FA (`enabled = 0`, secret, codes, counters), bumps the epoch, and ends the owner's live session, throwing out anyone who took over the account.
     - The page says the client can now sign in without a code and should turn 2FA on again from Account settings.
     - A confirmation email follows.
  4. **"I didn't ask for this":** the request is cancelled, nothing changes, and the admins get an email. The page tells the client their 2FA is unchanged and suggests changing their Google/LinkedIn password.
  5. **The admin sees the status on the client:** "Reset requested, waiting for the client", "Approved", "Declined" or "Expired".
- **Storage:** the link token is stored only as a hash, in D1, with the client, owner user id, requesting admin, created and expiry times, and status. Spending it is a conditional update, so it works once.
- **Limits:** at most 3 reset requests per client per day.
- **What this does and does not protect:** it stops anyone who only *claims* to be the client. It cannot stop someone who controls the client's mailbox, which for a Gmail client is the same account as their Google sign-in. Recovery codes stay the first line of defence. Before sending, the dashboard reminds the admin to confirm the request with the client on details already on file (Audit I4).

**Emails to the account address** use the existing mailer and plain wording, and contain no codes. One is sent when:
- 2FA is turned on or off, or the authenticator is replaced;
- new recovery codes are made;
- a recovery code is used to sign in;
- sign-in is paused;
- an admin asks to reset it (the approve-or-decline link), and when the reset is approved.

**Client deletion (Audit I6)** finds each owner's user id from the client's owner emails (lowercased) **and** from `users` rows whose lowercased email maps to the client. It does not rely only on the KV list, which can lag. For each owner it:
- deletes the `user_2fa` row and any `totp:*` KV keys;
- deletes the photo object;
- clears `name` and `picture` and both locks;

and the reply reports the counts. *Builder-check call.*

## Hazards

- **Deploy order:** the worker deploys before the website. An already-open old dashboard tab during that window gets:
  - for the emailed link: a `{step}` reply it does not understand;
  - for 2FA: role-less pending records refused.
  Both cost one repeat sign-in. Nothing fails open.

## What is left to the builder

- Module split in the dashboard, exact error wording (plain voice, no em dashes), and styling. Styling matches the existing dashboard cards, per the owner's 2026-12-09 ruling.
- The server secret used for the recovery-code HMAC (reuse the one `emailClaimValue` uses, or add one).

## Testing

**crm-api (`test/*.mjs`):**
- the CORS preflight allows PUT for the profile route; the avatar reply carries CORP `cross-origin`;
- case-variant emails resolve to one user;
- the profile save and locks survive a provider sign-in, and the resets clear them;
- photo size, type and rate limits;
- device-bypass with metadata records, old plain records, and epoch expiry; device-status;
- client turn-on (refused when already on), turn-off, and replace; the recent-sign-in rule;
- the code is asked at every client session route: the callback, email-signin with and without a trust token, and register-session;
- a role-less pending record is refused; admin by `ADMIN_EMAILS` only;
- admin setup returns recovery codes;
- recovery codes are single-use, including two at once, and accepted without the hyphen;
- TOTP replay is refused;
- the pause escalates and resets; the in-app counter is separate;
- the admin reset request (own code required; the email link; opening it changes nothing; approve resets and ends the session; decline cancels and emails admins; expiry; single use; replacing a pending request; 3 a day);
- the deletion clean-up by user id;
- KV-to-D1 secret migration on first use.

**Dashboard (node tests):**
- the Account page states: client off and on, admin with no codes, key session;
- only-on-OK "Saved";
- "This device" from device-status;
- the signin-link.js `{step}` reply;
- the recovery input swap;
- avatar-menu keyboard behaviour;
- the in-browser photo downscale.

**Browser check:** a fake server at 1280px and 390px.
