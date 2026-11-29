# Supabase setup

This guide takes MD LABS QUIZ from **Local Development Mode** to **Supabase
Mode**: real accounts, Postgres storage, cross-device Realtime rooms, Storage
uploads and the authoritative server-side game engine.

> **Status of this build:** the migrations and Edge Functions are complete. The
> SQL is syntax-checked and was applied successfully to an embedded PostgreSQL
> (PGlite) with Supabase's `auth` and `storage` schemas stubbed. It has **not**
> been executed against a live Supabase cloud project (no project credentials
> were available), and Docker is not installed here, so `supabase start` could
> not run either. Follow the verification checklist in section 10 before
> treating Supabase mode as production-ready.

---

## 0. What you need

- A Supabase project (free tier is enough to smoke-test).
- Node.js 18+.
- Optional: the Supabase CLI (`npm i -g supabase` or `npx supabase`).
- A public URL for the app. Locally that is `http://127.0.0.1:5173`; in
  production it is your deployed origin.

---

## 1. Create the project

1. Open <https://supabase.com/dashboard> → **New project**.
2. Choose an organisation, name, database password and region.
3. Wait for provisioning to finish.

## 2. Collect the public values

**Project Settings → API**:

| Value | Where it goes |
| --- | --- |
| Project URL (`https://<ref>.supabase.co`) | `SUPABASE_URL` |
| `anon` / publishable key | `SUPABASE_ANON_KEY` |
| `service_role` / secret key | `SUPABASE_SERVICE_ROLE_KEY` — server-side only |

**Project Settings → API → Project URL** is also the value you put in
`SITE_URL` only if you are hosting the app on the Supabase domain (you normally
are not — use your app origin instead).

> Never put the service-role key in `.env` values that get written to the
> browser, in `js/config.generated.js`, or in client code. `npm run env:write`
> deliberately ignores it.

---

## 3. Configure the browser build

Use either `.env` (documented here) or `.env.local` (gitignored). Both are read
by `npm run env:write`, and both naming styles work:

```dotenv
# .env.local — Vite-style names
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
VITE_SITE_URL=http://127.0.0.1:5173
```

```dotenv
# .env — original names
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
SITE_URL=http://127.0.0.1:5173

# Used only by the Supabase CLI / Edge Function deployment.
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVICE_ROLE_KEY
```

The anon key and the newer `sb_publishable_…` key both work. A `sb_secret_…`
key is rejected.

Then generate the public browser config:

```bash
npm run env:write
```

This writes `js/config.generated.js` containing **only** `SUPABASE_URL`,
`SUPABASE_ANON_KEY` and `SITE_URL`. Placeholder values are ignored, so a
half-filled template never overwrites real values from the other file. Reload
the app; the header should read **Supabase connected** instead of **Local
development mode**.

Mode detection lives in `js/config.js`:

- the URL must match `https://<ref>.supabase.co`,
- the anon/publishable key must pass the public-key check,
- otherwise the app stays in Local Development Mode.

The single browser client is created lazily in `js/lib/supabase.js` and reused
by `js/lib/backend-supabase.js`; no other module creates a second client.

You can also set `window.MDLABS_CONFIG` before `js/config.js` loads, which
overrides the generated file (useful for previews). If the app is later bundled
with Vite, `VITE_SUPABASE_*` values are read directly from `import.meta.env`.

---

## 4. Apply the database migrations

The migrations are ordered and must be applied in filename order:

```
supabase/migrations/20260101000000_init.sql             schema, RLS, auth triggers
supabase/migrations/20260101000100_api.sql              quiz/profile/analytics RPCs
supabase/migrations/20260101000200_game.sql             authoritative game engine
supabase/migrations/20260101000300_seed.sql             three public templates
supabase/migrations/20260101000400_storage_realtime.sql buckets + realtime
supabase/migrations/20260101000500_relational_layer.sql projections + RLS + notifications
```

The sixth migration is additive: it does not rewrite the shipped RPC contracts.
It adds `quiz_options`, `quiz_attempts`, `room_participants`, `live_sessions`,
`team_members` and `notifications`, backfills them with triggers, tightens room
visibility, and repairs the `sessions.mode` CHECK so `start_solo()` works.
See [`DATABASE.md`](./DATABASE.md) for the full schema and RLS matrix.

`supabase/config.toml` is already generated and configured for this app: local
site URL `http://127.0.0.1:5173`, auth redirects for both `127.0.0.1` and
`localhost`, email confirmation on, 2 MiB storage limit, Edge Function JWT
settings, and the database seed disabled (the starter templates are inserted by
migration `20260101000300_seed.sql`). Commit it with the project.

### Option A — Supabase CLI (recommended)

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push
```

`db push` applies every migration in order.

### Option B — SQL editor

Open **SQL Editor** in the dashboard and run each file, in order, top to bottom.
Do not skip `20260101000400_storage_realtime.sql`; without it uploads and
Realtime do not work.

### Option C — local stack (optional, needs Docker)

```bash
npx supabase start     # API 54321 · Studio 54323 · Inbucket 54324
npx supabase db reset  # rebuilds the local database from the migrations
npx supabase stop      # add --no-backup to discard local data
```

`supabase start` requires Docker Desktop or Podman. It was not run in the build
environment because neither is installed.

### What gets created

- `profiles`, `quizzes`, `questions`, `templates`
- `rooms`, `teams`, `participants`, `sessions`, `session_questions`, `answers`,
  `results`, `activity`
- relational projections: `quiz_options`, `quiz_attempts`,
  `room_participants`, `live_sessions`, `team_members`, `notifications`
- indexes, constraints and row-level security policies on **all 18 tables**
- an auth trigger that creates a profile for each new user
- RPCs for quiz CRUD, dashboards, analytics, room management, gameplay,
  scoring, results and solo practice
- notification RPCs: `list_notifications`, `unread_notification_count`,
  `mark_notification_read`, `mark_all_notifications_read`
- the `quiz-assets` and `avatars` Storage buckets with owner-only writes and
  public reads
- the `rooms` Realtime publication

**No fake users, quizzes or sessions are seeded in Supabase mode.** Only three
public starter templates are inserted. Empty states in the UI are real empty
states until real users create data.

---

## 5. Deploy the Edge Functions

Two functions need service-role access:

| Function | Purpose | Deploy command |
| --- | --- | --- |
| `delete-account` | Permanently delete the calling user and their uploaded files | `npx supabase functions deploy delete-account` |
| `maintain-rooms` | Close abandoned rooms and finalise sessions on a schedule | `npx supabase functions deploy maintain-rooms` |

`supabase/config.toml` already sets `verify_jwt = true` for `delete-account`
and `verify_jwt = false` for `maintain-rooms`, so no extra flag is needed.
`maintain-rooms` still authorises every call itself.

Set its shared secret once per project:

```bash
npx supabase secrets set MAINTAIN_ROOMS_SECRET=<long random string>
```

Project URL, anon key and service-role key are injected into hosted functions
automatically. For local function serving, put them plus
`MAINTAIN_ROOMS_SECRET` in `supabase/functions/.env` (never commit that file).

### Schedule housekeeping

In **Dashboard → Edge Functions → maintain-rooms → Schedules**, add a job every
30 minutes:

```
POST https://<ref>.supabase.co/functions/v1/maintain-rooms
x-mdlabs-cron-secret: <the MAINTAIN_ROOMS_SECRET value>
```

The `Authorization: Bearer <service-role key>` header is also accepted. Requests
with neither credential receive `401 Unauthorized`; this stops strangers from
closing live rooms. If your scheduler cannot send headers, use `pg_cron` +
`pg_net` and pass the secret from Vault.

---

## 6. Configure authentication

**Authentication → URL Configuration**:

| Setting | Value |
| --- | --- |
| Site URL | your app origin, e.g. `https://quiz.example.com` |
| Redirect URL | `https://quiz.example.com/verify-email.html` |
| Redirect URL | `https://quiz.example.com/reset-password.html` |

For local development add:

```
http://localhost:5173/verify-email.html
http://localhost:5173/reset-password.html
http://127.0.0.1:5173/verify-email.html
http://127.0.0.1:5173/reset-password.html
```

**Authentication → Providers → Email**:

- Enable email/password.
- If **Confirm email** is on, new users must verify before signing in. The app
  handles the session-based redirect on `verify-email.html`.
- Configure SMTP under **Project Settings → Auth → SMTP** for real delivery.
  Without SMTP, Supabase's built-in sender is rate-limited and meant for
  testing only.

**Password reset** uses `reset-password.html`. The page accepts both
session-based redirect links and explicit `?token=` links.

---

## 7. Storage

The storage migration creates:

| Bucket | Public read | Writes |
| --- | --- | --- |
| `quiz-assets` | yes | owner only, path scoped to the user ID |
| `avatars` | yes | owner only, path scoped to the user ID |

If you create buckets manually instead, keep the same names, set them public,
and recreate the four storage policies from
`20260101000400_storage_realtime.sql`.

Uploads are validated in the browser (type + size, max 2 MB) before upload.

---

## 8. Realtime

The migration adds `rooms` to the `supabase_realtime` publication. The app:

- subscribes to room changes for live lobby/phase updates,
- still polls room state as a safety net,
- never subscribes to `answers` or `participants` directly. Participant rows
  contain rejoin tokens and are intentionally not readable through RLS; all
  room state is returned by the `get_room_state()` RPC.

If Realtime appears silent, check **Database → Replication** and confirm `rooms`
is in the publication.

---

## 9. How Supabase mode works

- **Game engine:** all timing, scoring, duplicate-answer and late-answer
  handling, host permission checks and answer sanitisation run in Postgres
  RPCs. The browser never receives correct answers or points before reveal.
- **Adapter:** `js/lib/backend-supabase.js` maps the same API facade
  (`js/lib/api.js`) used by local mode to RPC calls, Auth, Realtime, Storage and
  the two Edge Functions. It reuses the single shared client in
  `js/lib/supabase.js`; no second browser client is created.
- **Relational layer:** six trigger-maintained tables mirror the canonical
  records for normal SQL access. Direct client writes are denied for game
  projections; `quiz_options` is the one owner-editable mirror and
  `notifications` allows only `is_read` changes.
- **Local mode remains available:** delete `js/config.generated.js` (or empty
  the values) and reload to return to Local Development Mode.

---

## 10. Verification checklist

Run this against the live project before production.

### Database

```sql
-- All tables and RPCs exist
select table_name from information_schema.tables
 where table_schema = 'public' order by 1;

select routine_name from information_schema.routines
 where routine_schema = 'public' order by 1;

-- Templates seeded, no fake users/quizzes
select count(*) from public.templates;   -- expect 3
select count(*) from public.quizzes;     -- expect 0 on a fresh project
select count(*) from public.profiles;    -- expect 0 until users sign up

-- Relational layer exists and is protected
select table_name from information_schema.tables
 where table_schema = 'public'
   and table_name in ('quiz_options', 'quiz_attempts', 'room_participants',
                      'live_sessions', 'team_members', 'notifications');

select relname, relrowsecurity from pg_class c
 join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by relname;  -- every row should be true

-- Four explicit command policies per table
select tablename,
       count(*) filter (where cmd = 'SELECT') as s,
       count(*) filter (where cmd = 'INSERT') as i,
       count(*) filter (where cmd = 'UPDATE') as u,
       count(*) filter (where cmd = 'DELETE') as d
  from pg_policies where schemaname = 'public'
 group by tablename order by tablename;  -- S/I/U/D = 1/1/1/1 everywhere
```

The browser facade can also be checked from the console in Supabase Mode:

```js
const { api } = await import('/js/lib/api.js');
await api.notifications.unreadCount();       // 0 on a fresh account
await api.notifications.list(20);            // []
```

### Auth

1. Sign up with a real email.
2. Confirm the verification email arrives and the link opens
   `/verify-email.html`.
3. Sign in, sign out.
4. Request a password reset; confirm the link opens `/reset-password.html` and
   the new password works.

### Creator flow

1. Create a quiz with all four question types.
2. Publish it; confirm validation blocks incomplete questions.
3. Upload a cover image and an avatar; confirm public URLs load.
4. Open the dashboard and analytics; confirm numbers come from real sessions.

### Multiplayer (two devices)

1. Host a room on device A.
2. Scan the QR on device B; confirm the code auto-fills and joining works.
3. Start the game; confirm questions and timers sync.
4. Submit answers from both devices at the same time; confirm both are stored
   and scored once.
5. Confirm late answers are rejected after the grace window.
6. Confirm a non-host cannot use host RPCs.
7. Finish the game; confirm results, teams, CSV and analytics.

### Edge Functions

```bash
# Should return 401 without a session and delete with one
curl -i -X POST "https://<ref>.supabase.co/functions/v1/delete-account"

# Should return 401 without the shared secret
curl -i -X POST "https://<ref>.supabase.co/functions/v1/maintain-rooms"

# Should return a JSON summary of rooms processed
curl -i -X POST "https://<ref>.supabase.co/functions/v1/maintain-rooms" \
  -H "x-mdlabs-cron-secret: <MAINTAIN_ROOMS_SECRET>"
```

### Security spot checks

- Signed-out users cannot read private drafts or private/solo rooms.
- A user cannot update or delete another user's quiz.
- Participants cannot read `participants` or `room_participants` rejoin data
  directly; the token is not present in the relational projection.
- Answers/points are absent from room state until reveal; `answers`,
  `session_questions` and `results` are not directly readable.
- One user cannot read or rewrite another user's notifications; only `is_read`
  can be changed.
- The service-role key never appears in any file served to the browser.

---

## 11. Production checklist

- [ ] All six migrations applied in order.
- [ ] Relational projections backfilled and RLS matrix verified.
- [ ] Both Edge Functions deployed; `maintain-rooms` scheduled.
- [ ] `MAINTAIN_ROOMS_SECRET` set and sent by the scheduler.
- [ ] `SITE_URL` set to the production origin.
- [ ] Auth Site URL + both redirect URLs configured for production.
- [ ] SMTP configured and test emails received.
- [ ] Storage buckets public with owner-only write policies.
- [ ] `rooms` in the Realtime publication.
- [ ] HTTPS only; static files served by a real static host (not `server.mjs`).
- [ ] `js/config.generated.js` contains only public values.
- [ ] `.env` and `supabase/functions/.env` are not deployed or committed.
- [ ] Full two-device game and verification checklist above passed.

---

## 12. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Header still says “Local development mode” | `js/config.generated.js` missing/invalid, or URL/key format rejected by `js/config.js` |
| `permission denied for table …` | Migrations not fully applied, or the signed-in role/RLS policy does not match |
| Room state never updates | Realtime publication missing `rooms`; polling should still work as fallback |
| Uploads fail | `quiz-assets`/`avatars` buckets or storage policies missing |
| Verification email never arrives | SMTP not configured, or redirect URL not allow-listed |
| `delete-account` returns 500 | Function missing `SUPABASE_SERVICE_ROLE_KEY` in its environment |
| `maintain-rooms` returns 401 | Scheduler did not send `x-mdlabs-cron-secret`, or `MAINTAIN_ROOMS_SECRET` was not set |
| `supabase start` fails | Docker Desktop / Podman is not installed or not on `PATH` |
| QR code points to localhost | `SITE_URL` still set to the local origin; re-run `npm run env:write` |
