# MD LABS QUIZ — Live Quiz Room delivery report

**Status:** frontend deployed to GitHub Pages; Supabase migration and Edge Function deployment pending access.

The ZIP contains the full vanilla HTML / CSS / JavaScript ES-module application plus Supabase migrations and Edge Function sources. No React, Next.js, Vite, PHP, MySQL, or Tailwind code was introduced. Arabic quiz text and RTL layout remain in place.

## Deliverable

- `MD-LABS-QUIZ.zip` at the workspace root.
- Browser config restored to Supabase mode in `js/config.generated.js`.
- Only the public Supabase URL and publishable anon key are present in browser files. No service-role key is included.
- The ZIP excludes `node_modules/`, `.env.local`, `supabase/.temp/`, `tests/.tmp/`, and temporary browser harnesses.
- `.env.example`, `package.json`, `server.mjs`, docs, tests, migrations, and Edge Function sources are included.

## Deployment

- Repository: https://github.com/MOHAMEDDHAHRI77/md-labs-quiz
- Live site: https://MOHAMEDDHAHRI77.github.io/md-labs-quiz/
- GitHub Pages is enabled from `main` at `/`, with `.nojekyll` at the repo root.
- `SITE_URL` was regenerated to the capitalized Pages URL, so QR invitations point to `https://MOHAMEDDHAHRI77.github.io/md-labs-quiz/join.html?code=...`.
- The lowercase hostname returned 404 from this network; the capitalized hostname is canonical.
- Static route checks for the root, `index.html`, `host.html`, `join.html`, `play.html`, `results.html`, `js/config.generated.js`, and `js/lib/qr.js` returned HTTP 200.
- Live browser check of `index.html`, `host.html`, `join.html`, `play.html`, and `results.html` showed the expected titles, “Supabase connected,” no local-development banner, no viewport overflow, and no console errors.
- Live QR check produced payload `https://MOHAMEDDHAHRI77.github.io/md-labs-quiz/join.html?code=ABC123`.
- Supabase migrations and Edge Functions are not yet applied.

## Live Room files

Implementation and verification touchpoints:

- `js/data/seed.js` — Arabic AIDS awareness quiz/template, seven questions, proposed exact answer sets, `AIDS_QUIZ_ID`, `AIDS_TEMPLATE_ID`, and the host verification notice.
- `js/lib/api-local.js` — authoritative local room engine: room lifecycle, server clock, manual progression, exact-set scoring, one submission, late/unanswered rows, reconnect state, and final score recomputation.
- `js/lib/backend-local.js` — local backend binding.
- `js/lib/backend-supabase.js` — Supabase RPC facade, JSONB-only answers, viewer tokens, and structured late-result mapping.
- `js/lib/api.js` — backend-agnostic API proxy.
- `js/lib/page-utils.js` — participant identity persisted in `sessionStorage`.
- `js/lib/qr.js` and `js/vendor/qrcode.mjs` — QR rendering and QR tests.
- `js/pages/host.js` — lobby, QR/link sharing, settings, verification gate, host-only controls, and manual advancement.
- `js/pages/join.js` — code entry, `?auto=1` QR deep links, name/auth handling, and duplicate-participant protection.
- `js/pages/play.js` — player lobby, answer selection, server-time countdown, reveal/wait state, refresh recovery, and RTL question UI.
- `js/pages/builder.js` — multi-correct answer authoring and settings preservation.
- `js/pages/results.js`, `js/ui/components.js` — final scores, podium, medals, ties, and fewer-than-three handling.
- `css/game.css`, `css/app.css`, `css/base.css`, `css/layout.css`, `css/tokens.css`, `css/auth.css`, `css/home.css` — responsive RTL styling, reduced-motion rules, multi-select states, verification notice, and podium presentation.
- `tests/unit.test.mjs`, `tests/qr.test.mjs`, `tests/syntax-check.mjs` — static and regression coverage.
- `docs/SUPABASE-SETUP.md`, `docs/DATABASE.md`, `docs/TESTING.md`, `README.md` — setup and operational documentation.

All 19 existing route pages remain present: `404.html`, `analytics.html`, `builder.html`, `dashboard.html`, `explore.html`, `forgot-password.html`, `host.html`, `index.html`, `join.html`, `login.html`, `play.html`, `profile.html`, `quiz.html`, `reset-password.html`, `results.html`, `settings.html`, `setup.html`, `signup.html`, and `verify-email.html`.

## Migrations

- `supabase/migrations/20260101000000_init.sql` — preserved.
- `supabase/migrations/20260101000100_api.sql` — preserved.
- `supabase/migrations/20260101000200_game.sql` — preserved; room-specific behaviour is superseded by the new migration.
- `supabase/migrations/20260101000300_seed.sql` — preserved.
- `supabase/migrations/20260101000400_storage_realtime.sql` — preserved.
- `supabase/migrations/20260101000500_relational_layer.sql` — preserved.
- `supabase/migrations/20260101000600_live_room.sql` — new Live Room migration. It defines the room-state/session-results/JSONB submit RPC signatures, structured late answers, unanswered recording, host-controlled progression helpers, final recomputation, settings precedence, participant session backfill, Realtime/publication support, grants, and revokes for internal helpers.

**Important:** this migration was statically reviewed and syntax-checked as text only. It has not been compiled or pushed to a live Postgres database.

## Features implemented

- Host-controlled progression for the Arabic quiz/template: questions never auto-advance; explicit host Next is required.
- Legacy rooms retain their previous auto-advance behaviour; host settings override quiz defaults.
- Join by six-character room code or QR deep link, including `?auto=1` prefilled links.
- Sign-in when required and display-name prompt only when the profile has no usable name.
- Participant token/session binding, duplicate-account protection, and no player-facing host controls.
- One submission per question; repeated submissions return the stored result.
- Exact-set scoring for multi-correct questions: every correct option must be selected and no incorrect option may be selected.
- Unanswered questions are stored as zero-valued rows when a question closes.
- Final scores are recomputed from stored answers before the podium is shown.
- Server-authoritative 20-second question timer with reveal and no automatic next question in manual rooms.
- Refresh/reconnect recovery from the current room state.
- Hidden correct answers before question close.
- Final podium with medals, ties, and correct rendering with only two players.
- Arabic RTL copy, original MD LABS palette/identity, responsive layouts, and reduced-motion rules.

## Tests actually executed

### Static and regression suite (after restoring Supabase config)

- `npm test` passed.
- Syntax check: 49 JavaScript modules, 19 HTML pages, 7 stylesheets; no unresolved imports, missing assets, or placeholders.
- QR tests: 20 passed, 0 failed.
- Unit tests: 652 passed, 0 failed.

### Clean-extract package verification

- The regenerated ZIP was expanded to a clean temporary folder. `js/config.generated.js` contained the Supabase public config; `DELIVERY-REPORT.md` and `20260101000600_live_room.sql` were present; `.env.local`, `supabase/.temp/`, `tests/.tmp/`, and `node_modules/` were absent.
- `npm test` passed in the extracted folder with the same results: 49 JS modules, 19 HTML pages, 7 stylesheets, QR 20/20, and unit 652/652.
- The extracted package was served on `http://127.0.0.1:5199`. Key routes (`index.html`, `host.html`, `join.html`, `play.html`, `results.html`, `builder.html`, `setup.html`) loaded with expected titles, the “Supabase connected” label, no local-development banner, no viewport overflow at 1000px, and no console errors on the host, join, play, results, builder, or setup pages.
- The index page rendered correctly but its homepage RPC fetch failed with `net::ERR_TUNNEL_CONNECTION_FAILED`; the browser sandbox could not reach `supabase.co`. Hosted data paths were therefore not retested in this pass.
- Browser QR check from the extracted origin produced a 33×33 code with 546 dark modules, valid SVG and PNG output, a rendered canvas, and payload `http://127.0.0.1:5173/join.html?code=GWRZCP`, with no console errors.

### Earlier full-app browser sweep

- All 19 pages loaded with no console errors and no page-level horizontal overflow at 800px.
- A 390px sweep found no document overflow after fixes, including unauthenticated auth pages.
- Builder CRUD, publish/edit, quiz preview, and all four question types were exercised.
- Solo session `ses_mwsa2rjk37c6v09` scored 3,488.
- Individual room `FXCRWH` and team room `8KU45Y` were exercised, including QR, code join, reveal, leaderboard, and results.
- A Supabase-mode smoke check showed “Supabase connected,” 0 console errors, and 0 failed/4xx requests.

### Live Room browser pass (temporary Local Development Mode)

- Room `GWRZCP` / `room_mx24zlo85011ef6`: QR deep-link prefill, signed-out name prompt, three players, verification gate, and host-locked Start were verified.
- Question 1 expired after the server deadline; three unanswered rows were stored, the reveal appeared, and the room stayed on question 1 until the host advanced.
- Questions 3–6 verified stored selections, exact scoring, duplicate submission rejection, invalid-token rejection, and reload recovery.
- First room finished with podium: Layla 3,964 🥇, Sara 1,789 🥈, Omar 978 🥉; result URL `results.html?session=ses_mx2539hzz2wsriy`.
- Room `3RA2G7` / `room_mx259dl4kmq2jxo`: two players; question 7 exact-set check scored the complete correct set 984 points and an incomplete set 0.
- Two-player podium rendered gold/silver with no bronze.
- Player results for `ses_mx25b5hvi2l4jao` rendered podium, leaderboard, and breakdown; stored-answer sums matched final scores (984/984 and 0/0) across 14 stored answers.
- No console errors were observed in the tested host and player tabs.

## Remaining issues and user-side work

1. The frontend is deployed, but `20260101000600_live_room.sql` has not been compiled, pushed, or applied to hosted Supabase. Live Postgres/PostgREST overload resolution, RLS, RPC behaviour under real JWT roles, and Realtime delivery remain unverified.
2. Edge Functions `delete-account` and `maintain-rooms` are included but not deployed. `MAINTAIN_ROOMS_SECRET` and the cron header `x-mdlabs-cron-secret` are not configured.
3. Hosted auth redirects, SMTP, and cross-device hosted multiplayer remain unverified in this workspace.
4. A broad network-log sweep was not run after the final Live Room edits; only console errors and filtered network queries were checked. In the clean-extract browser pass, the current sandbox could not reach `supabase.co` (`ERR_TUNNEL_CONNECTION_FAILED`), so hosted RPC/auth paths were not retested there. An earlier Supabase-mode smoke check did pass with 0 failed/4xx requests.
5. Local Development Mode is origin-scoped. An isolated `localhost` origin could not see a room created on `127.0.0.1`; this is expected for the browser-only engine, not a Supabase-mode limitation.
6. The source photograph was not supplied. Circled answer choices could not be independently verified; seeded answer keys remain proposed and are gated behind the host review prompt.
7. The lowercase Pages hostname returned 404 from this network; the capitalized hostname is the canonical link.

## Backend setup still required

Run the documented Supabase steps from the extracted package:

```bash
npm install
npm run env:write
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push
npm run supabase:functions
npm test
```

Set hosted redirect URLs to the Pages URL above, configure SMTP, `MAINTAIN_ROOMS_SECRET`, and the cron secret in the Supabase dashboard. `SITE_URL` is already set to the hosted domain. Verify the Arabic answer choices against the source sheet before starting a live room.
