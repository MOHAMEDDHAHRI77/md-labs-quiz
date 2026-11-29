# Testing

This document records what was actually tested for this build, with the commands
and browser steps needed to reproduce each result. It separates **verified** from
**not verified** so nothing here overstates what was run.

- Test date: 13 November 2026
- Environment: Windows, Node.js, Chromium (in-app browser), local dev server
  `http://127.0.0.1:5173`
- Mode: **Local Development Mode** (no Supabase credentials available in the
  build environment)

---

## 1. Automated suites

Run everything from the project root:

```bash
npm test
```

This runs three suites in order.

### 1.1 Static syntax / import / asset check

```bash
npm run check
# same as: node tests/syntax-check.mjs
```

It checks that:

- every JS module parses (`node --check` on each file),
- every relative `import` resolves to a real file,
- every local HTML `src`/`href` and CSS `url()` asset exists,
- every page has an ES module entry script (the static `404.html` is exempt),
- no leftover work markers or filler text remain.

Result for this build:

```
✔ Checked 49 JS modules, 19 HTML pages, 7 stylesheets.
✔ No unresolved imports, missing assets or placeholders.
```

### 1.2 QR encode/decode test

```bash
npm run test:qr
# same as: node tests/qr.test.mjs
```

The suite generates QR codes for five payloads at four error-correction levels
(20 codes) and decodes each one with the independent `jsQR` decoder. The decoder
is vendored under `tests/vendor/` with its Apache-2.0 licence, so no install
step is needed and nothing test-only ships to the browser.

Result for this build:

```
QR tests: 20 passed, 0 failed
```

### 1.3 Unit test suite

```bash
node tests/unit.test.mjs
```

Coverage includes:

- seed integrity: 7 quizzes, 38 questions, 3 templates, unique IDs, valid
  question rules, image references, categories and demo password hash shape;
- config and invitation-URL behaviour;
- QR determinism, invitation payload, empty-payload rejection, SVG escaping;
- formatting, password-score and status helpers;
- local scoring and validation helpers.

Result for this build:

```
Unit tests: 494 passed, 0 failed
```

### 1.4 Full run

```
> md-labs-quiz@1.0.0 test
> node tests/syntax-check.mjs && node tests/qr.test.mjs && node tests/unit.test.mjs

  ✔ Checked 49 JS modules, 19 HTML pages, 7 stylesheets.
  ✔ No unresolved imports, missing assets or placeholders.
QR tests: 20 passed, 0 failed
Unit tests: 494 passed, 0 failed
```

---

## 2. Browser verification (manual, local mode)

Start the app first:

```bash
npm run dev
# http://127.0.0.1:5173
```

### 2.1 Homepage and mini quiz

1. Open `/index.html`.
2. Scroll to the mini quiz and click **Start**.
3. Answer all five questions within the 15-second rounds.
4. Confirm feedback, next-question flow and the final score screen.

Verified: mini quiz completed end to end. Final score rendered correctly
(example run: 150 / 750), answer feedback and restart worked.

### 2.2 Navigation and theme

- Clicked every header/footer link across the site.
- Confirmed no dead links; missing pages land on `/404.html`.
- Toggled light/dark/system theme and reloaded.

Verified: theme changes both the document theme and the stored preference.
No console errors.

### 2.3 Authentication

1. `/login.html` → **Use demo account**.
2. Confirm redirect to the dashboard with real counts and quizzes.
3. Signed out via the account menu.
4. Checked `/signup.html`, `/forgot-password.html`, `/reset-password.html`,
   `/verify-email.html`.

Verified: demo sign-in, sign-out, form validation, password strength meter,
show/hide password, local verification and reset links (surfaced honestly
because no mail server exists in local mode).

### 2.4 Quiz CRUD and builder

1. Create a quiz, add MCQ, true/false, short-answer and image questions.
2. Reorder questions, edit options and correct answers, save as draft.
3. Publish and confirm validation blocks incomplete questions.
4. Duplicate and delete a quiz.

Verified: create, read, update, reorder, publish, duplicate and delete.

### 2.5 Explore

- Searched by term; filtered by category; changed sort order; loaded more.

Verified: 6 public seeded quizzes, correct category counts, correct
pluralisation, honest empty state for no matches.

### 2.6 Hosting a room + QR

1. `/host.html` → choose a published quiz → **Create room**.
2. Copy the room code and invitation URL.
3. Download the QR as PNG.

Verified: unique 6-character room code, real QR rendered as SVG, PNG download,
copy code/link. The QR payload is `/join.html?code=…`, and the join page
auto-fills the code from the query string.

### 2.7 Joining and lobby

1. Open `/join.html?code=<CODE>` in another tab.
2. Enter a display name and join.
3. Confirm the participant appears in the host roster and lobby.

Verified: auto-filled code, anonymous join without an account, lobby roster,
ready state and team assignment.

### 2.8 Full live game (single participant)

Room `DFBWAT` (`room_mwf836cf2cd2s79`):

- Host started the game; questions opened in sync.
- Answered question 6 correctly; awarded **591 speed-bonus points**.
- Host ended the game; participant auto-redirected to results.
- Results showed podium, leaderboard, six-question breakdown and CSV export.

Verified: question reveal, score calculation, host summary, participant results,
CSV download (real blob download, toast confirmation).

### 2.9 Two-participant team game (concurrency regression)

This test caught a real bug and then verified the fix.

**Bug:** two tabs answering the same question at nearly the same instant could
overwrite each other. `localStorage` writes were read-modify-write without
serialisation, so the second writer could start from a stale snapshot. In the
first race test (`XL5ZUN`) only one of two answers was stored.

**Fix:** `updateDb` in `js/lib/store.js` is now asynchronous and serialises every
transaction with the Web Locks API:

```js
navigator.locks.request('mdlabs:db:lock', { mode: 'exclusive' }, run)
```

All call sites in `api-local.js` and `auth-local.js` now `await updateDb(...)`.

**Re-test:** room `JYQYV5` (`room_mwf8hmc4jbzsu1x`), teams mode, 2 teams.

1. Host created the team room, opened the lobby.
2. `Ace` joined on Blue Bolts; `Bolt` joined on Teal Titans.
3. Host started the game.
4. Both players answered question 1 at almost the same time.
5. Confirmed both answers were stored (`2 of 2 answered` in both tabs).
6. Scores: Ace 990, Bolt 0; team scores Blue Bolts 990 / Teal Titans 0.
7. Host ended the game; both participants reached the results screen.

Verified after the fix:

- both answers recorded (race fixed),
- per-question and team leaderboards,
- viewer highlighting (`You`) on each participant's own results,
- six-question breakdown, team standings, CSV export,
- no console errors in either participant tab.

### 2.10 Automatic phase progression

With auto-advance and a 6-second reveal configured, the room moved from
`question` → `reveal` → next `question` without host input. Host manual
**Next question**, **Close question**, **Pause/Resume** and **End game** were
also exercised.

### 2.11 Remaining pages

Smoke-checked with real local data:

- `/dashboard.html` — real counts, recent sessions, templates, activity.
- `/analytics.html` — creator totals and per-quiz question accuracy aggregated
  across sessions.
- `/profile.html` — public profile; other users' emails never shown.
- `/settings.html` — Profile, Appearance, Security, Data & account tabs.
- `/setup.html` — local-mode status, masked config, copyable commands,
  connection test disabled with an explanation.
- `/404.html` — recovery links work.

---

## 3. Responsive verification

Method: loaded each page in same-origin iframes at fixed widths and measured

```js
Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
  > window.innerWidth + 1
```

### 3.1 Widths tested

| Width | Represents |
| --- | --- |
| 360 px | small phone |
| 390 px | common phone |
| 768 px | tablet |

### 3.2 Pages tested at 360 / 390 px

Homepage, explore, login, signup, dashboard, builder, host, join, play, results,
analytics, profile, settings, setup, 404 and quiz detail.

Result: no horizontal page overflow on any page.

Two real overflow bugs were found and fixed during this pass:

1. **Logged-out header overflow at ≤760 px.** `Sign in` + `Get started` did not
   fit next to the menu button. `.header-actions .header-signup` is now hidden
   at ≤760 px; the same action remains available in the mobile menu.
2. **Single-column grids used `1fr`.** A grid child with long content could
   force the track wider than the viewport. Every mobile rule now uses
   `minmax(0, 1fr)` (dashboard, analytics, settings, builder, quiz hero,
   auth shell, game layouts, homepage sections, form grids, …).

### 3.3 Tablet

At 768 px the header collapses to the mobile menu and page grids switch to a
single column without overflow. Play and host screens remain usable.

Decorative elements (hero orbs, the marquee track) extend beyond the viewport by
design and sit inside `overflow: hidden` containers, so they do not create page
scroll.

---

## 4. Supabase mode — locally validated, not cloud-verified

All six migrations were parsed statement-by-statement with
`pg-query-emscripten`, then applied in order to **PGlite** (an embedded
PostgreSQL) with Supabase's `auth` and `storage` schemas stubbed. The run
created 18 public tables, 3 starter templates, 0 quizzes and 2 storage buckets.
Every public table has RLS enabled and four explicit command policies.

A functional smoke test on the same database also verified the new relational
layer: `questions.options` → `quiz_options` mirroring, owner edits flowing back
to `questions`, `activity` → `notifications` mirroring, and
`list_notifications` / `unread_notification_count` / `mark_notification_read` /
`mark_all_notifications_read`. This catches SQL syntax, ordering, dependency and
trigger errors; it does **not** exercise Supabase's real auth/storage services,
JWT roles, RLS or Realtime.

The following could **not** be executed here and must be run by whoever applies
the backend:

- SQL migrations applied to a live Supabase project,
- RLS policies under real JWT roles,
- Postgres RPC game engine behaviour (timers, duplicate/late answers, host
  permissions),
- cross-device Realtime rooms,
- Storage uploads and public reads,
- Edge Functions (`delete-account`, `maintain-rooms`),
- Supabase email verification and password reset delivery.

Reasons: no Supabase project credentials, no `psql`, no Docker, and no outbound
ability to create a project from this environment.

The adapter (`js/lib/backend-supabase.js`), migrations and Edge Functions are
complete and locally validated, but they are **unverified against a live
project**. The setup page states this honestly. See
[`SUPABASE-SETUP.md`](./SUPABASE-SETUP.md) for the deployment and smoke-test
checklist.

---

## 5. What "passing" means here

- All automated suites pass with the counts above.
- Every page loads without unexpected console errors in local mode.
- The complete local multiplayer loop (host → join → play → reveal → results)
  works across two participants, including teams and simultaneous answers.
- No horizontal overflow at 360, 390 and 768 px.
- No feature claims a test that was not run.
