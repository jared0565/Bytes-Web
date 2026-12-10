# Settings length limits and branding labels: implementation plan

**Goal:** close first-audit items 8 and 9. Company Name boxes stop at the length the server keeps, and every branding control on the client's Chatbot Behavior card has a name.

**Owner decision (2026-12-10, "go"):** options 1A, the Website settings fix and 2A, as proposed.

**Branch:** `fix/settings-labels-limits` from `main` (4c5d7dd).

**Audit (2026-12-10):** a fresh Opus reviewer found 0 Critical, 3 Important and 8 Minor. All are folded in below; the two key claims (the build lists its tests by name; `history.mjs` saves site settings as admin) were re-checked first-hand.

## Global constraints
- Copy the Manage Clients markup (`index.html` 589-623): `for=` on labels (606, 611, 618), `aria-label` on the picker (613), `aria-labelledby` on the switch (596), `maxlength="40"` (608), `type="url"` (619). No visual change.
- No em dash in customer copy. Dashboard CSS stays as it is.
- Stage files by name; run `aramid check --staged` before each commit; never `--no-verify`.

## Task 1: Markup on two settings views (`bytes-website/public/dashboard/index.html`)
Client Chatbot Behavior card (745, 789-810), plus the admin Website settings Company Name (1099).

1. **Failing test first:** add `bytes-website/scripts/test-settings-labels.mjs`.
   - It uses `node:test` and `assert`, with one `test()` per check, so each failure shows separately.
   - Parse by tag, not by attribute order: pull each control's whole tag with `/<(input|label|p)\b[^>]*\bid="ID"[^>]*>/`, with the quotes included, because `settings-wl-color` is a prefix of `settings-wl-color-picker`. Then test attributes inside that tag. `test-account-page.mjs:312` already checks this way.
   - **Checks:**
     - `#settings-company-name` has `maxlength="80"`;
     - `#site-company-name` has `maxlength="80"`;
     - `#settings-wl-name` has `maxlength="40"`;
     - `#settings-wl-avatar` has `type="url"`;
     - exactly one `<label for="X">` exists for X in `settings-wl-name`, `settings-wl-color` and `settings-wl-avatar`;
     - `#settings-wl-color-picker` has an `aria-label`;
     - `#settings-branding` has `aria-labelledby="settings-branding-label"`, exactly one element has that id, and its text contains "Powered by BytesFX";
     - `#settings-branding` has `aria-describedby="settings-branding-note"`, and that id exists once. This is my call, beyond the Manage Clients pattern: the note says why the switch is locked on Free and Starter.
   - **Wire it into the build:** add `&& node --test scripts/test-settings-labels.mjs` to the `build` script in `bytes-website/package.json`, before `vite build`. The build names every test file and CI runs only `npm run build`, so an unlisted file never runs.
   - Run it and watch every check fail.
2. **Markup:**
   - `maxlength="80"` on 745 and 1099; `maxlength="40"` on `#settings-wl-name`;
   - `for=` on the three branding labels;
   - `aria-label="Pick accent colour"` on the picker;
   - `id="settings-branding-label"` on the "Show Powered by" `<p class="sett-label">`, plus `aria-labelledby` and `aria-describedby` on the switch;
   - `type="url"` on the avatar box.
3. Run the new test until it passes, then the full `npm run build`.

## Task 2: Website settings server cap (`bytes-website/crm-api-worker/src/index.js:3875`)
1. **Failing test first:** in `crm-api-worker/test/history.mjs`, after the assertion at 119-121, add an admin POST to `/api/site-settings` with `companyName: 'B'.repeat(100)` and check that `cfgOf('default').companyName.length === 80`.
   - It must come after 119-121, because line 120's `.find` takes the first companyName history row.
   - Watch it fail: it stores 100 today.
2. Change `.slice(0, 120)` to `.slice(0, 80)` at 3875. This is safe because every reader already cuts to 80: `companyNameFor` (index.js:4130) and the chat worker (`chatbot-api/src/index.ts:591`).
3. Run all server suites: `node bytes-website/crm-api-worker/test/run.mjs`.

## Task 3: Check and finish
- **Browser check:** Vite, at `/dashboard/index.html`, with the API mocked to return `whiteLabelEnabled: true` so the branding section shows.
  - Screenshots of the card at 1280 and 390 px, compared against `main`: expect no visible change.
  - An accessibility snapshot showing each branding control's name. This is the real evidence, because none of the changes can be seen.
- **Final review:** one fresh review of the branch.
- **Report:** then the merge question.

## Not in scope
- A character counter (1B), server errors for long names (1C), and grouping the branding section (2B).
- The card's `<label>Bot Mode</label>` (748; its only control is a hidden input) and `<label>AI Model</label>` (756). They aren't branding controls, so they're outside item 9. Turning them into `<p>` could change their look; that is a later choice for the owner.
- Saved names longer than the limit stay until they are next saved. The server then cuts them, as it always has for client names. The house name is "BytesFX Ltd" in tests; its production value hasn't been checked, because that would need the owner's yes.
