# Database architecture

MD LABS QUIZ uses Supabase Postgres as the single source of truth in Supabase
Mode. The browser talks to it only through the shared client in
`js/lib/supabase.js`; pages import `js/lib/api.js`, which selects either the
local adapter or `js/lib/backend-supabase.js`.

Two rules shape the schema:

1. **The shipped RPCs remain authoritative.** Quiz authoring, game timing,
   scoring, host checks and answer sanitisation still live in the SECURITY
   DEFINER functions in `20260101000100_api.sql` and
   `20260101000200_game.sql`. The browser never receives correct answers or
   points before reveal.
2. **The relational layer is a projection.** The six tables requested by the
   data model are maintained by triggers from the canonical records. This lets
   analytics/BI tooling use ordinary SQL without creating a second write path,
   duplicating the browser client, or leaking rejoin tokens.

---

## 1. Migration order

Apply these files in order (`npm run supabase:push` does this):

| File | Purpose |
| --- | --- |
| `20260101000000_init.sql` | Core tables, constraints, indexes, RLS, auth triggers |
| `20260101000100_api.sql` | Quiz/profile/dashboard/analytics RPCs and grants |
| `20260101000200_game.sql` | Authoritative live game engine RPCs |
| `20260101000300_seed.sql` | Three public starter templates only |
| `20260101000400_storage_realtime.sql` | Storage buckets/policies, Realtime publication |
| `20260101000500_relational_layer.sql` | Six relational projections, sync triggers, notification RPCs, tightened RLS, `solo` mode fix |

The first five migrations were not rewritten. The sixth is additive and safe to
apply to an existing project.

Locally, all six migrations were parsed statement-by-statement
(`pg-query-emscripten`) and applied in order to PGlite with Supabase's `auth`
and `storage` schemas stubbed: **456 statements, 18 public tables, every table
with RLS enabled and explicit SELECT/INSERT/UPDATE/DELETE policies**. A
functional smoke test also confirmed option mirroring, reverse option edits,
notification mirroring and all four notification RPCs.

---

## 2. Canonical records and relational projections

| Relational table | Canonical source | Direction | Notes |
| --- | --- | --- | --- |
| `quiz_options` | `questions.options` + `questions.correct_option_ids` | Bidirectional | Owner may edit rows directly; `save_quiz()` remains the documented authoring API. `is_correct` is owner-only. |
| `quiz_attempts` | `results` + `sessions` + `participants` | System → projection | One row per participant/session, with score, accuracy, rank, timing and completion. |
| `room_participants` | `participants` | System → projection | Deliberately omits `participants.token`. |
| `live_sessions` | `sessions` + `rooms` | System → projection | Joins session state to room code/status/settings. |
| `team_members` | `participants.team_id` | System → projection | Only participants assigned to a team appear. |
| `notifications` | `activity` | System → projection | Payload is immutable; users may only toggle `is_read`. |

Original tables that remain canonical: `profiles`, `quizzes`, `questions`,
`templates`, `rooms`, `teams`, `participants`, `sessions`, `session_questions`,
`answers`, `results`, `activity`.

### Table groups

- **Identity/content:** `profiles`, `quizzes`, `questions`, `quiz_options`,
  `templates`
- **Live game:** `rooms`, `teams`, `participants`, `room_participants`,
  `sessions`, `session_questions`, `live_sessions`, `answers`, `results`,
  `quiz_attempts`
- **Audit/messaging:** `activity`, `notifications`

---

## 3. Trigger synchronization

| Trigger | Fires on | Effect |
| --- | --- | --- |
| `questions_sync_options` | `questions` INSERT/UPDATE/DELETE | Rebuilds that question's `quiz_options` rows from `options` and `correct_option_ids`. |
| `quiz_options_sync_question` | `quiz_options` INSERT/UPDATE/DELETE | Rebuilds `questions.options` and `correct_option_ids` from the rows. Nested firing is guarded with `pg_trigger_depth()`. |
| `results_sync_attempts` | `results` INSERT/UPDATE/DELETE | Upserts/deletes the matching `quiz_attempts` row. |
| `sessions_sync_attempts` | `sessions` UPDATE of `mode`, `status`, `ended_at` | Propagates status/mode/completion to attempts. |
| `participants_sync_room_view` | `participants` INSERT/UPDATE/DELETE | Upserts/deletes `room_participants`. |
| `sessions_sync_live_view` | `sessions` INSERT/UPDATE/DELETE | Upserts/deletes `live_sessions`. |
| `rooms_sync_live_view` | `rooms` UPDATE of code/status/index/settings/solo | Refreshes the room fields on `live_sessions`. |
| `participants_sync_team_members` | `participants` INSERT/UPDATE/DELETE | Upserts/deletes `team_members` when `team_id` changes. |
| `activity_sync_notifications` | `activity` INSERT/UPDATE/DELETE | Upserts/deletes the matching `notifications` row. |
| `notifications_lock_identity` | `notifications` BEFORE UPDATE | Rejects changes to `user_id`, `type`, `message` or `entity_id`. Only `is_read` may change. |

Backfill statements populate all six projections for data that existed before
the migration. All sync functions are `SECURITY DEFINER` with a fixed
`search_path`, so RLS on the canonical tables cannot block projection writes.

### Bug fixed by the sixth migration

`start_solo()` has always inserted `sessions.mode = 'solo'`, but the original
inline CHECK allowed only `individual` and `team`. The constraint was replaced
with one that allows `individual`, `team` and `solo`. Without this, solo
practice fails on a freshly created project.

---

## 4. Access helpers

These `SECURITY DEFINER` helpers keep RLS expressions small and prevent alias
shadowing inside subqueries:

- `public.room_is_public(room_id text)` — true only for a non-solo room whose
  settings are not private and whose quiz is published/public.
- `public.can_read_room(room_id text)` — true for a public room, or for the
  host/signed-in participant of any room. Anonymous callers cannot read private
  or solo rooms.
- `public.quiz_owner_id(quiz_id text)` — owner of a quiz, used by
  `quiz_attempts` and `questions` policies.
- `public.quiz_owner_id_for_question(question_id text)` — owner resolved
  through the parent question, used by `quiz_options` policies.

---

## 5. RLS matrix

Every table in `public` has RLS enabled. All 18 tables have explicit policies
for SELECT, INSERT, UPDATE and DELETE; restrictive `false` policies are used
where clients must never write directly.

| Table | SELECT | INSERT / UPDATE / DELETE |
| --- | --- | --- |
| `profiles` | Own row only; public creator data comes from `get_profile()` RPC | INSERT/UPDATE own; DELETE denied |
| `quizzes` | Published/public quizzes or owner | Owner only |
| `questions` | Quiz owner only | Quiz owner only |
| `quiz_options` | Quiz owner only; `is_correct` never public here | Quiz owner only |
| `quiz_attempts` | Player or quiz owner | Denied — maintained by triggers/RPCs |
| `templates` | Everyone (starter templates) | Denied — service role only |
| `rooms` | `can_read_room(id)` | Denied — RPC/Edge Function only |
| `room_participants` | `can_read_room(room_id)`; no token column | Denied — system-maintained |
| `live_sessions` | `can_read_room(room_id)` or host | Denied — system-maintained |
| `teams` | `can_read_room(room_id)` | Denied — RPC only |
| `team_members` | `can_read_room(room_id)` | Denied — system-maintained |
| `participants` | Denied (token is secret) | Denied — RPC only |
| `sessions` | Host only | Denied — RPC only |
| `session_questions` | Denied (answers hidden) | Denied — RPC only |
| `answers` | Denied | Denied — RPC only |
| `results` | Denied | Denied — RPC only |
| `activity` | Own row only | Denied — written by `log_activity()` |
| `notifications` | Own row only | Own row only, but payload is immutable; only `is_read` may change |

Public question/option payloads are sanitised by `get_quiz()` and
`get_room_state()`, not by granting SELECT on `answers`, `session_questions` or
`correct_option_ids`.

### Privileges

`anon` and `authenticated` receive only the table privileges their policies
need. The service-role key and secret keys never appear in browser code or in
`js/config.generated.js`. Edge Functions use the service role server-side.

---

## 6. Notification RPCs and browser adapter

The sixth migration adds:

- `list_notifications(p_limit integer, p_unread_only boolean)` → JSON array
- `unread_notification_count()` → integer
- `mark_notification_read(p_notification_id text)` → JSON row
- `mark_all_notifications_read()` → integer count

All four require `authenticated` and scope every row to `auth.uid()`.

The same surface is exposed through the existing facade:

```js
import { api } from './js/lib/api.js';

const all = await api.notifications.list(20);
const unread = await api.notifications.list(20, { unreadOnly: true });
const count = await api.notifications.unreadCount();
await api.notifications.markRead(all[0].id);
await api.notifications.markAllRead();
```

- Supabase Mode: `js/lib/backend-supabase.js` calls the four RPCs through the
  shared client.
- Local Development Mode: `js/lib/api-local.js` mirrors the same rows and
  `is_read` behaviour over the existing local `activity` store, so both modes
  return the same shape.

No second Supabase client is created; all data access reuses
`getSupabaseClient()`.

---

## 7. Validation and deployment status

Validated here:

- All six migrations parse and apply in order to embedded PostgreSQL.
- All 18 public tables have RLS and four explicit command policies.
- Trigger smoke test: option forward sync, option reverse edit, notification
  sync, notification list/count/mark-read/mark-all-read.
- `npm test` passes after the adapter changes.

Not validated here (requires the user's project):

- Applying the migrations to a live Supabase project.
- RLS under real Supabase JWT roles.
- Cross-device Realtime, Storage and Edge Functions.
- Hosted auth redirects and SMTP delivery.

No website deployment was performed. Apply with `npm run supabase:push`, then
follow [`SUPABASE-SETUP.md`](./SUPABASE-SETUP.md) section 10 for the live smoke
checklist.
