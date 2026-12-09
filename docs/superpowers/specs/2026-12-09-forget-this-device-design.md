# Forget this device and log out: design

Date: 2026-12-09. Size: a small change. Revised the same day after an audit (see "Audit changes"). Approved by the owner on 2026-12-09: "The design is approved and the wordings are fine. Offer it in the login screen as well."

## Why

Since #173, logging out keeps a browser's 30-day 2FA trust ("Don't ask for 2FA on this device for 30 days"). Nothing in the dashboard can undo it. The owner's case, in their words: "I'm at this computer and want it to forget me." That is someone about to leave a computer, so the live 30-day session has to end as well as the trust.

## Goals

- From the dashboard, an admin can make this browser forget its 2FA trust and end the session in one action.
- The next sign-in on this browser asks for the 2FA code.
- Ordinary Logout keeps behaving as it has since #173: the trust survives it.

## Non-goals

- Forgetting a browser you are not at (a lost laptop). The server keeps no list of a user's remembered browsers; that would be a separate project.
- Clients. Only admin sign-ins use 2FA and device trust.

## Anti-goals

- Reporting success while the browser is still trusted.
- Ending the session and then failing the forget. The page would then say "stays signed in" over a session that is gone, while the trust is still alive.

## Approaches

1. **"Forget this device and log out", one avatar-menu item.** *Chosen by the owner.* One click when walking away, and nothing is left behind.
2. "Forget this device" alone. The session stays open on a computer being left.
3. A tick box at Logout. It puts a question in front of every logout, and needs a dialog.

## Design

### Trust is carried by the stored token only (audit H2)

Today the trust lives in two places:
- the token in the dashboard's storage (`bytes_device_trust`);
- an httpOnly `device_token` cookie on crm-api. `/api/auth/device-bypass` falls back to it, and the OAuth callback reads it (`checkDeviceToken`).

The cookie can hold a different token from storage. That happens when site data was cleared for web.bytesfx.com only, or the box was ticked on another allowed origin (`ALLOWED_ORIGINS` includes bytes-website.bmorris0565.workers.dev and localhost). The page then cannot see or delete the cookie's record, because the cookie is cross-site and httpOnly. So a forget could not be proven.

The change:
- Stop using the cookie as a trust carrier. `issueDeviceToken` stops setting it.
- The cookie fallback in `/api/auth/device-bypass` and the `checkDeviceToken` call in the OAuth callback are removed.
- The stored token, which the dashboard already sends before every provider sign-in, becomes the only source.

Cost: a browser whose site storage was cleared is asked for the code once. Records made by existing cookies simply run out.

### Server: `POST /api/auth/logout`

The route takes an optional JSON body `{ forgetDevice: true, trustToken }`.
- **A plain logout** (no body, as the dashboard sends today) is unchanged and keeps the trust.
- **A JSON body that does not parse** gets 400 before anything is changed.
- **With `forgetDevice`**, the order is:
  1. Delete `device:<trustToken>` first, outside the route's existing catch-all. A `trustToken` that is not a UUID gets 400. A failed delete replies 5xx, and nothing else changes: the session lives on.
  2. Only then end the session and delete the cookies, as a plain logout does. The leftover `device_token` cookie is deleted too, with the attributes it was set with.
  3. Reply `{ success: true, forgotten: true }`.
- A record already gone (its 30 days ran out) still counts as forgotten. KV delete does not mind.

Deleting by token needs no further check: the token is a random secret, and holding it only ever lets its holder end a trust. The route's existing Origin check already guards it from other sites.

**A leftover one-time bypass (audit L1).** A one-time bypass already minted lives at most 10 minutes. Its record will store the device token, and the callback will check that `device:<token>` still exists before honouring it.

### Dashboard

- **The menu item.** A new avatar-menu item, **"Forget this device and log out"**, last in the menu. It is a `<button class="dropdown-item">` like its neighbours, shown and hidden with `hidden`. It is shown only when the role is admin and the browser holds `bytes_device_trust`. With the cookie gone, that token is the whole trust, so the rule is exact.
- **The handler.** It lives in a module (`device-forget.js`, handed to `main.js` through `modules.js` like `signin-link.js`), so a test can drive it with a fake fetch. On click:
  - set `disabled` and `aria-busy` on the item while waiting;
  - post the body above;
  - only `res.ok && data.forgotten === true` is success; a plain `{ success: true }` is a failure.
- **On success:** remove `bytes_device_trust`, `bytes_session_jwt` and `agency_user_role`, set a one-time `sessionStorage` flag, and reload. The login screen reads the flag once and shows the centred notice the sign-in screen already uses (`showLoginNotice`), titled **"Device forgotten"**, with **"This device was forgotten. Your next sign-in will ask for your 2FA code."**
- **On failure:** nothing is removed. The message **"This device could not be forgotten. Check your connection and try again."** shows in a `role="alert"` line under the page header, not in the menu, which closes on any click (audit H3). Focus returns to the avatar button.

### Deploy order (audit M1)

The worker deploys before the website in the existing workflow (`deploy-worker.yml`: tests, chatbot-api, crm-api, website). Until the new worker is live, an old route would end the session without forgetting. The client's `forgotten === true` rule makes that a reported failure, never a false success.

### KV timing (audit L2)

Cloudflare KV deletes can take up to about a minute to reach other locations. A sign-in from this same browser goes to the nearest location, which normally sees its own write. The wording promises the next sign-in, not an instant one. The risk is noted, not engineered around.

## Tests

`crm-api-worker/test/trust.mjs` gains these checks:
- A forgetting logout makes the next sign-in ask for the code.
- It works with the token alone, with no cookie.
- A plain empty-body logout still replies 200 and keeps the trust.
- A KV `delete` that throws gives a non-2xx reply, no `forgotten`, and the session still alive.
- A non-UUID `trustToken` gets 400 and deletes nothing.
- A forget with a kicked session token still deletes the trust and does not end the newer session.
- A bypass minted before the forget is not honoured after it.
- With the cookie fallback gone, a browser holding only the old cookie is asked for the code.

`scripts/test-dashboard-saves.mjs` (or a new dashboard script test) drives the module with a fake fetch:
- **Success** clears the three keys and reloads.
- **Failures** touch neither storage nor the session, and do not reload: a 200 without `forgotten`, a 500, and a network failure.
- **The item** is shown only for an admin holding a token.

## Customer wording (approved by the owner, 2026-12-09)

- Menu item: "Forget this device and log out"
- Login-screen button: "Forget this device"
- Notice title: "Device forgotten"
- Notice text: "This device was forgotten. Your next sign-in will ask for your 2FA code."
- On failure: "This device could not be forgotten. Check your connection and try again."

## Audit changes (2026-12-09)

An independent review found these, each checked against the code:

| | Change |
|---|---|
| H1 | The forget deletes first; a failure leaves the session alive. Bad JSON gets 400. |
| H2 | The cookie stops carrying trust, so a forget is complete and provable. |
| H3 | The failure message moves out of the menu, which closes on any click. The item is busy while it waits. |
| M1 | Only `forgotten: true` counts as success. |
| M2 | The notice needs a title, a fourth customer string. |
| M4 | The handler is a module, tested with a fake fetch, not by matching source text. |
| L1 | A bypass minted before the forget is re-checked. |
| L2 | KV timing is noted. |

Rejected: "trust.mjs never fails the run". The runner (`test/run.mjs`) counts FAIL lines and exits 1. #173's run showed "✗ trust: 7 passed, 1 failed" on the old code.

## The login screen (owner: "Offer it in the login screen as well", 2026-12-09)

A browser can be signed out and still remembered (a plain Logout keeps the trust). The login screen therefore offers the same forget, without a session.

- **The button.** A **"Forget this device"** button, under the sign-in buttons. It is shown only when the browser holds `bytes_device_trust`. The role is not known on the login screen, and only admins ever get a trust token.
- **The request.** It posts the same `{ forgetDevice: true, trustToken }` to `POST /api/auth/logout`. With no session, the route deletes the trust record and replies `forgotten: true`. Ending a session it does not have changes nothing.
- **On success:** remove `bytes_device_trust`, hide the button, and show the same notice: "Device forgotten" and "This device was forgotten. Your next sign-in will ask for your 2FA code."
- **On failure:** keep the token, and show the same failure line in `#login-error`.
- **The handler.** The same `device-forget.js` module serves both places, and the tests drive the login-screen path too.

## My calls, for the owner to check

- Last place in the avatar menu, and hidden when this browser isn't remembered.
- No confirmation dialog, the same as Logout.
- A failed forget keeps you signed in.
- The cookie stops carrying trust; the cost is one extra code after site data is cleared.
