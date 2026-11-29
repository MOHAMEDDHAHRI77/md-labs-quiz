# MD LABS QUIZ

A complete multiplayer quiz platform built with **HTML5, CSS3, vanilla JavaScript ES Modules and Supabase**. No React, Vue, Angular, Tailwind, PHP or MySQL.

Players join a live room with a short code or a **real scannable QR code**, answer timed questions, earn speed bonuses, and watch the leaderboard update. Creators build quizzes with four question types, host games, and review honest analytics computed from real sessions.

---

## Quick start (no credentials needed)

```bash
cd md-labs-quiz
npm run dev
```

Open **http://127.0.0.1:5173**.

The app starts in **Local Development Mode** — clearly labelled in the UI:

- Accounts, quizzes, rooms, answers and results are stored in this browser.
- Multiplayer runs across tabs on the same machine using `localStorage` + `BroadcastChannel` + the Web Locks API.
- Passwords are hashed with PBKDF2-SHA256 (per-user salt) using WebCrypto.
- Seeded quizzes, creators and templates are real local records. Every statistic is computed from stored activity, never hard-coded.

> WebCrypto requires `http://localhost` or `http://127.0.0.1`. Opening the files with `file://` will not work.

### Demo account

| Email | Password |
| --- | --- |
| `demo@mdlabs.quiz` | `Demo1234!` |

The sign-in page also has a one-click **Use demo account** button.

### Try live multiplayer on one machine

1. Sign in and choose a quiz on **Host a game** → **Create room**.
2. Copy the room code or scan the QR with a phone camera (same network + Supabase needed for a phone; local mode is same-browser/tabs).
3. Open **Join a room** in another tab, enter the code and a display name.
4. Start the game from the host tab. Questions open together, answers are scored on arrival, and results are saved.

---

## Modes

| | Local Development Mode | Supabase Mode |
| --- | --- | --- |
| Activation | Default when no credentials | Valid `SUPABASE_URL` + anon key in `js/config.generated.js` |
| Storage | Browser `localStorage` | Postgres with row-level security |
| Live sync | Tabs in one browser | Realtime across devices |
| Auth | Local PBKDF2 accounts + demo account | Supabase Auth (email verification + reset) |
| Game engine | `js/lib/api-local.js` | Postgres RPCs in `supabase/migrations` |
| QR / joining | Works, same browser | Works across phones and computers |
| UI label | “Local development mode” banner | “Supabase connected” status |

Supabase is **not** required to explore, build quizzes, host, play or review analytics.

---

## Features

### Homepage
Animated game-show hero, live platform totals, featured quizzes from real data, four question-type showcase, how-it-works, multiplayer section, category browser, footer join form, and a genuinely playable **5-question mini quiz** with 15-second rounds and local scoring.

### Quizzes and builder
- Create, edit, duplicate, publish/unpublish and delete quizzes.
- Multiple-choice, true/false, short-answer and image questions.
- Options, correct answers, accepted short answers, explanations, images, per-question time limit and points.
- Drag-free reorder buttons, draft/private and published/public states.
- Validation before publish, cover image selection/uploads, quiz-level default settings.
- Search, category filters with counts, sorting (popular, newest, A–Z, most questions) and load-more.

### Live multiplayer
- Unique 6-character room codes.
- Real QR codes generated locally (vendored MIT encoder), SVG display, PNG download, copyable invite URL.
- QR payload is the live `join.html?code=…` URL, so the code auto-fills on the join page.
- Lobby roster, ready state, host team assignment, team names.
- Host controls: start, close question, pause/resume, next/reveal, end game.
- Optional auto-advance, reveal time, live leaderboard and late joining.
- Server-side question timing, one answer per player, late-answer rejection, speed bonus scoring.
- Answers and points stay hidden until reveal.
- Reconnection with participant tokens; host-only controls enforced by host identity.
- Results: podium, full leaderboard, team standings, six summary metrics, per-question stats, CSV export.

### Analytics, profile and settings
- Creator analytics across sessions and per-quiz question accuracy, computed from real answers.
- Public profiles that never expose other users’ email addresses.
- Tabbed settings: profile, appearance (light/dark/system), security (password), data export, local-data reset and account deletion.

### Setup page
Honest runtime status, masked public config, copyable commands/snippets, five deployment steps, and a real connection test (disabled with an explanation in local mode).

---

## Project structure

```
md-labs-quiz/
├── *.html                     # 19 pages (home, explore, auth, dashboard, builder, host, play, results, …)
├── css/                       # tokens, base, layout, app, home, auth, game
├── js/
│   ├── config.js              # mode detection, SITE_URL, invitation URL
│   ├── config.generated.js    # public config generated by npm run env:write
│   ├── data/seed.js           # local demo creators, quizzes, questions, templates
│   ├── lib/                   # store, auth, API facade, local/Supabase backends, QR, charts, …
│   ├── pages/                 # one ES module per page
│   ├── ui/                    # shared shell + components
│   └── vendor/                # vendored QR encoder and Supabase SDK
├── assets/                    # SVG covers, avatars, question images, logo, favicon
├── supabase/
│   ├── config.toml            # CLI config (local ports, auth redirects, function JWT)
│   ├── migrations/            # schema, RPCs, game engine, seed, storage, relational layer
│   └── functions/             # delete-account, maintain-rooms
├── scripts/write-env.mjs      # .env → public browser config
├── tests/                     # syntax, QR and unit suites
├── server.mjs                 # zero-dependency dev server
├── docs/                      # database architecture + Supabase setup + testing checklist
├── BUILD-LOG.txt              # step-by-step build record
└── .env.example
```

---

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` / `npm start` | Serve the app at `http://127.0.0.1:5173` |
| `npm run env:write` | Turn `.env` into `js/config.generated.js` (public values only) |
| `npm run check` | Syntax, import, asset and placeholder checks |
| `npm run test:qr` | Generate and independently decode QR codes |
| `npm test` | All static checks + QR decode + unit suite |
| `npm run supabase:login` | Sign the Supabase CLI in |
| `npm run supabase:link` | Link this folder to your project |
| `npm run supabase:push` | Apply the migrations to the linked project |
| `npm run supabase:functions` | Deploy both Edge Functions |
| `npm run supabase:start` / `stop` | Local Supabase stack (requires Docker) |

The QR decode test uses the independent **jsQR** decoder, vendored under
`tests/vendor/` with its Apache-2.0 licence. No install step is needed, and the
decoder is never shipped to the browser.

---

## Supabase mode

1. Create a Supabase project.
2. Copy `.env.example` → `.env` (or create a gitignored `.env.local`) and fill in the public URL, anon/publishable key, site URL and (for CLI/Edge deployment only) the service-role key. Both `SUPABASE_*` and `VITE_SUPABASE_*` names work.
3. Run `npm run env:write` to generate **public** browser config.
4. Apply the six migrations and deploy the two Edge Functions.
5. Configure auth redirect URLs.
6. Reload the app — it switches to Supabase mode automatically.

Full instructions: [`docs/SUPABASE-SETUP.md`](docs/SUPABASE-SETUP.md).
Schema, trigger projections and RLS: [`docs/DATABASE.md`](docs/DATABASE.md).

The Postgres game engine is authoritative: timers, scoring, duplicate answers, late answers, host permissions and answer sanitisation all run in RPCs. The browser never receives correct answers or points before reveal. The relational layer (`quiz_options`, `quiz_attempts`, `room_participants`, `live_sessions`, `team_members`, `notifications`) is maintained by triggers from those canonical records.

---

## Testing

What was run, how to reproduce it, and current results: [`docs/TESTING.md`](docs/TESTING.md).

Summary of the delivered build:

- `npm test`: **49 JS modules, 19 HTML pages, 7 stylesheets** checked; **20/20 QR codes** decoded; **494 unit checks** passed.
- Browser-verified: homepage mini quiz, navigation, demo auth, quiz CRUD, explore search, host room creation with live QR, anonymous join with auto-filled code, lobby, two-participant scoring, teams, reveal, leaderboards, results, CSV, analytics, profile, settings, setup, 404, theme switching.
- Database layer: six migrations parsed and applied to embedded PostgreSQL (18 tables, RLS + four command policies per table); trigger and notification RPC smoke test passed. No live Supabase project was available or deployed to.

---

## Honest limitations

- **Local Development Mode is same-browser only.** Cross-device play requires Supabase. The UI says so.
- **All six Supabase migrations were applied to an embedded PostgreSQL (PGlite) with `auth`/`storage` stubbed, but not to a live Supabase project** in the build environment (no project credentials, `psql` or Docker). They are provided in full and must be applied and smoke-tested before production. Supabase cross-device Realtime, RLS under real JWT roles and the Edge Functions are therefore **not verified against a live project**.
- Email delivery in local mode is simulated in a development outbox; verification/reset links are surfaced honestly on the page instead of pretending an email was sent.
- The dev server is for development, not production hosting. Serve the static files from any static host (Netlify, Vercel, Cloudflare Pages, S3, nginx) and set `SITE_URL` to that origin.
- The vendored QR encoder is MIT-licensed `qrcode-generator`; the Supabase SDK is vendored to avoid a CDN dependency.

No testimonials are shown because there are no genuine customer testimonials to show.
