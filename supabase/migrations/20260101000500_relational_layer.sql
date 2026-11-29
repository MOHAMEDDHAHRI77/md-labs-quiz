-- ═══════════════════════════════════════════════════════════════
-- MD LABS QUIZ — complete relational layer
--
-- Additive migration. The first five migrations stay untouched: the app's
-- authoritative write path remains the SECURITY DEFINER RPCs there. The six
-- tables below are maintained relational projections of that data, so analytics
-- and integrations can use normal SQL without duplicating clients or exposing
-- rejoin tokens / correct answers.
--
--   requested table      canonical source
--   -------------------  ----------------------------------------------
--   quiz_options         questions.options + correct_option_ids
--   quiz_attempts        results + sessions + participants
--   room_participants    participants (token deliberately omitted)
--   live_sessions        sessions + rooms
--   team_members         participants.team_id
--   notifications        activity
-- ═══════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ── Repair the solo-mode constraint ─────────────────────────────
-- start_solo() has always inserted mode = 'solo'; the original inline CHECK
-- only allowed individual/team, so solo practice failed on a fresh project.
alter table public.sessions drop constraint if exists sessions_mode_check;
alter table public.sessions
  add constraint sessions_mode_check
  check (mode in ('individual', 'team', 'solo'));

-- Keep the shared timestamp trigger available even if this migration is run
-- against a partially applied project.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ── Access helpers used by RLS ──────────────────────────────────
create or replace function public.room_is_public(p_room_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_public boolean := false;
begin
  select case
           when r.solo then false
           when coalesce(r.settings ->> 'visibility', '') = 'private' then false
           when q.id is null then false
           when q.visibility = 'public' and q.status = 'published' then true
           else false
         end
    into v_public
    from public.rooms r
    left join public.quizzes q on q.id = r.quiz_id
   where r.id = p_room_id;

  return coalesce(v_public, false);
end;
$$;

create or replace function public.can_read_room(p_room_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then return false; end if;

  -- Public rooms may be observed by anyone with the id/code; private and solo
  -- rooms are visible only to the host or a signed-in participant.
  if public.room_is_public(p_room_id) then return true; end if;
  if auth.uid() is null then return false; end if;
  if v_room.host_id = auth.uid() then return true; end if;
  if exists (
    select 1 from public.participants p
     where p.room_id = p_room_id and p.user_id = auth.uid()
  ) then return true; end if;

  return false;
end;
$$;

-- Returns the quiz owner without forcing policies to resolve an unqualified
-- column from inside a subquery (where the quiz alias would shadow it).
create or replace function public.quiz_owner_id(p_quiz_id text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select owner_id from public.quizzes where id = p_quiz_id;
$$;

-- quiz_options is keyed by question_id, not quiz_id. Resolve ownership through
-- the parent question instead of duplicating the quiz id in the projection.
create or replace function public.quiz_owner_id_for_question(p_question_id text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select q.owner_id
    from public.questions qu
    join public.quizzes q on q.id = qu.quiz_id
   where qu.id = p_question_id;
$$;

grant execute on function public.room_is_public(text) to anon, authenticated;
grant execute on function public.can_read_room(text) to anon, authenticated;
grant execute on function public.quiz_owner_id(text) to anon, authenticated;
grant execute on function public.quiz_owner_id_for_question(text) to anon, authenticated;

-- ═══════════════════════════════════════════════════════════════
-- 1. quiz_options
-- ═══════════════════════════════════════════════════════════════
create table if not exists public.quiz_options (
  id text primary key,
  question_id text not null references public.questions (id) on delete cascade,
  position integer not null default 0 check (position >= 0),
  option_text text not null default '' check (char_length(option_text) <= 300),
  is_correct boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint quiz_options_id_unique unique (question_id, id),
  constraint quiz_options_position_unique unique (question_id, position)
);

create index if not exists quiz_options_question_idx
  on public.quiz_options (question_id, position);
create index if not exists quiz_options_correct_idx
  on public.quiz_options (question_id) where is_correct;

drop trigger if exists quiz_options_touch on public.quiz_options;
create trigger quiz_options_touch before update on public.quiz_options
  for each row execute function public.touch_updated_at();

-- questions.options (jsonb) -> quiz_options (rows)
create or replace function public.sync_quiz_options_from_question()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- The reverse sync below updates questions; ignore that nested trigger.
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    delete from public.quiz_options where question_id = old.id;
    return old;
  end if;

  delete from public.quiz_options where question_id = new.id;

  insert into public.quiz_options (id, question_id, position, option_text, is_correct)
  select
    coalesce(nullif(o ->> 'id', ''), new.id || '_o' || ord),
    new.id,
    (ord - 1)::int,
    coalesce(o ->> 'text', ''),
    (o ->> 'id') = any (new.correct_option_ids)
  from jsonb_array_elements(coalesce(new.options, '[]'::jsonb))
       with ordinality as t(o, ord);

  return null;
end;
$$;

drop trigger if exists questions_sync_options on public.questions;
create trigger questions_sync_options
  after insert or update or delete on public.questions
  for each row execute function public.sync_quiz_options_from_question();

-- One-time backfill for quizzes saved before this migration existed.
insert into public.quiz_options (id, question_id, position, option_text, is_correct)
select
  coalesce(nullif(o ->> 'id', ''), q.id || '_o' || ord),
  q.id,
  (ord - 1)::int,
  coalesce(o ->> 'text', ''),
  (o ->> 'id') = any (q.correct_option_ids)
from public.questions q
cross join lateral jsonb_array_elements(coalesce(q.options, '[]'::jsonb))
       with ordinality as t(o, ord)
on conflict (id) do update set
  question_id = excluded.question_id,
  position = excluded.position,
  option_text = excluded.option_text,
  is_correct = excluded.is_correct,
  updated_at = now();

-- quiz_options (rows) -> questions.options (jsonb).
-- This makes direct owner edits safe; save_quiz() remains the canonical API.
create or replace function public.sync_question_from_quiz_options()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_question_id text := coalesce(new.question_id, old.question_id);
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if v_question_id is null then return coalesce(new, old); end if;

  update public.questions q
     set options = coalesce((
           select jsonb_agg(jsonb_build_object(
                    'id', o.id,
                    'text', o.option_text
                  ) order by o.position)
             from public.quiz_options o
            where o.question_id = v_question_id
         ), '[]'::jsonb),
         correct_option_ids = coalesce((
           select array_agg(o.id order by o.position)
             from public.quiz_options o
            where o.question_id = v_question_id and o.is_correct
         ), '{}'::text[])
   where q.id = v_question_id;

  return null;
end;
$$;

drop trigger if exists quiz_options_sync_question on public.quiz_options;
create trigger quiz_options_sync_question
  after insert or update or delete on public.quiz_options
  for each row execute function public.sync_question_from_quiz_options();

-- ═══════════════════════════════════════════════════════════════
-- 2. quiz_attempts
-- ═══════════════════════════════════════════════════════════════
create table if not exists public.quiz_attempts (
  id text primary key,
  session_id text not null references public.sessions (id) on delete cascade,
  participant_id text not null references public.participants (id) on delete cascade,
  quiz_id text references public.quizzes (id) on delete set null,
  user_id uuid references public.profiles (id) on delete set null,
  team_id text references public.teams (id) on delete set null,
  mode text not null default 'individual'
    check (mode in ('individual', 'team', 'solo')),
  status text not null default 'active'
    check (status in ('active', 'ended')),
  score integer not null default 0,
  correct_count integer not null default 0,
  answered_count integer not null default 0,
  total_questions integer not null default 0,
  accuracy integer not null default 0 check (accuracy between 0 and 100),
  avg_time_ms integer not null default 0,
  rank integer not null default 0,
  team_rank integer,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint quiz_attempts_one_per_participant unique (session_id, participant_id)
);

create index if not exists quiz_attempts_quiz_idx
  on public.quiz_attempts (quiz_id, started_at desc);
create index if not exists quiz_attempts_user_idx
  on public.quiz_attempts (user_id, started_at desc);
create index if not exists quiz_attempts_session_idx
  on public.quiz_attempts (session_id, rank);

drop trigger if exists quiz_attempts_touch on public.quiz_attempts;
create trigger quiz_attempts_touch before update on public.quiz_attempts
  for each row execute function public.touch_updated_at();

create or replace function public.sync_quiz_attempt_from_result()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.sessions;
  v_participant public.participants;
begin
  if tg_op = 'DELETE' then
    delete from public.quiz_attempts where id = old.id;
    return old;
  end if;

  select * into v_session from public.sessions where id = new.session_id;
  select * into v_participant from public.participants where id = new.participant_id;

  insert into public.quiz_attempts (
    id, session_id, participant_id, quiz_id, user_id, team_id, mode, status,
    score, correct_count, answered_count, total_questions, accuracy,
    avg_time_ms, rank, team_rank, started_at, ended_at, completed
  )
  values (
    new.id, new.session_id, new.participant_id,
    v_session.quiz_id, v_participant.user_id,
    coalesce(new.team_id, v_participant.team_id),
    coalesce(v_session.mode, 'individual'),
    coalesce(v_session.status, 'active'),
    new.score, new.correct_count, new.answered_count, new.total_questions,
    new.accuracy, new.avg_time_ms, new.rank, new.team_rank,
    coalesce(v_session.started_at, now()), v_session.ended_at,
    coalesce(v_session.status, 'active') = 'ended'
  )
  on conflict (id) do update set
    session_id = excluded.session_id,
    participant_id = excluded.participant_id,
    quiz_id = excluded.quiz_id,
    user_id = excluded.user_id,
    team_id = excluded.team_id,
    mode = excluded.mode,
    status = excluded.status,
    score = excluded.score,
    correct_count = excluded.correct_count,
    answered_count = excluded.answered_count,
    total_questions = excluded.total_questions,
    accuracy = excluded.accuracy,
    avg_time_ms = excluded.avg_time_ms,
    rank = excluded.rank,
    team_rank = excluded.team_rank,
    started_at = excluded.started_at,
    ended_at = excluded.ended_at,
    completed = excluded.completed,
    updated_at = now();

  return null;
end;
$$;

drop trigger if exists results_sync_attempts on public.results;
create trigger results_sync_attempts
  after insert or update or delete on public.results
  for each row execute function public.sync_quiz_attempt_from_result();

create or replace function public.sync_quiz_attempts_from_session()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.quiz_attempts
     set mode = new.mode,
         status = new.status,
         ended_at = new.ended_at,
         completed = (new.status = 'ended'),
         updated_at = now()
   where session_id = new.id;
  return null;
end;
$$;

drop trigger if exists sessions_sync_attempts on public.sessions;
create trigger sessions_sync_attempts
  after update of mode, status, ended_at on public.sessions
  for each row execute function public.sync_quiz_attempts_from_session();

insert into public.quiz_attempts (
  id, session_id, participant_id, quiz_id, user_id, team_id, mode, status,
  score, correct_count, answered_count, total_questions, accuracy,
  avg_time_ms, rank, team_rank, started_at, ended_at, completed
)
select
  r.id, r.session_id, r.participant_id, s.quiz_id, p.user_id,
  coalesce(r.team_id, p.team_id), coalesce(s.mode, 'individual'),
  coalesce(s.status, 'active'), r.score, r.correct_count, r.answered_count,
  r.total_questions, r.accuracy, r.avg_time_ms, r.rank, r.team_rank,
  coalesce(s.started_at, now()), s.ended_at,
  coalesce(s.status, 'active') = 'ended'
from public.results r
join public.sessions s on s.id = r.session_id
join public.participants p on p.id = r.participant_id
on conflict (id) do update set
  score = excluded.score,
  correct_count = excluded.correct_count,
  answered_count = excluded.answered_count,
  total_questions = excluded.total_questions,
  accuracy = excluded.accuracy,
  avg_time_ms = excluded.avg_time_ms,
  rank = excluded.rank,
  team_rank = excluded.team_rank,
  status = excluded.status,
  mode = excluded.mode,
  completed = excluded.completed,
  updated_at = now();

-- ═══════════════════════════════════════════════════════════════
-- 3. room_participants  (participants without the rejoin token)
-- ═══════════════════════════════════════════════════════════════
create table if not exists public.room_participants (
  id text primary key references public.participants (id) on delete cascade,
  room_id text not null references public.rooms (id) on delete cascade,
  session_id text,
  user_id uuid references public.profiles (id) on delete set null,
  team_id text references public.teams (id) on delete set null,
  name text not null,
  avatar_url text not null default '',
  score integer not null default 0,
  ready boolean not null default false,
  connected boolean not null default true,
  is_host boolean not null default false,
  joined_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists room_participants_room_idx
  on public.room_participants (room_id, score desc);
create index if not exists room_participants_user_idx
  on public.room_participants (user_id);
create index if not exists room_participants_team_idx
  on public.room_participants (team_id);

drop trigger if exists room_participants_touch on public.room_participants;
create trigger room_participants_touch before update on public.room_participants
  for each row execute function public.touch_updated_at();

create or replace function public.sync_room_participant()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.room_participants where id = old.id;
    return old;
  end if;

  insert into public.room_participants (
    id, room_id, session_id, user_id, team_id, name, avatar_url,
    score, ready, connected, is_host, joined_at, last_seen
  )
  values (
    new.id, new.room_id, new.session_id, new.user_id, new.team_id,
    new.name, new.avatar_url, new.score, new.ready, new.connected,
    new.is_host, new.joined_at, new.last_seen
  )
  on conflict (id) do update set
    room_id = excluded.room_id,
    session_id = excluded.session_id,
    user_id = excluded.user_id,
    team_id = excluded.team_id,
    name = excluded.name,
    avatar_url = excluded.avatar_url,
    score = excluded.score,
    ready = excluded.ready,
    connected = excluded.connected,
    is_host = excluded.is_host,
    joined_at = excluded.joined_at,
    last_seen = excluded.last_seen,
    updated_at = now();

  return null;
end;
$$;

drop trigger if exists participants_sync_room_view on public.participants;
create trigger participants_sync_room_view
  after insert or update or delete on public.participants
  for each row execute function public.sync_room_participant();

insert into public.room_participants (
  id, room_id, session_id, user_id, team_id, name, avatar_url,
  score, ready, connected, is_host, joined_at, last_seen
)
select p.id, p.room_id, p.session_id, p.user_id, p.team_id, p.name,
       p.avatar_url, p.score, p.ready, p.connected, p.is_host,
       p.joined_at, p.last_seen
from public.participants p
on conflict (id) do update set
  room_id = excluded.room_id,
  session_id = excluded.session_id,
  user_id = excluded.user_id,
  team_id = excluded.team_id,
  name = excluded.name,
  avatar_url = excluded.avatar_url,
  score = excluded.score,
  ready = excluded.ready,
  connected = excluded.connected,
  is_host = excluded.is_host,
  joined_at = excluded.joined_at,
  last_seen = excluded.last_seen,
  updated_at = now();

-- ═══════════════════════════════════════════════════════════════
-- 4. live_sessions
-- ═══════════════════════════════════════════════════════════════
create table if not exists public.live_sessions (
  id text primary key references public.sessions (id) on delete cascade,
  room_id text references public.rooms (id) on delete set null,
  quiz_id text references public.quizzes (id) on delete set null,
  host_id uuid references public.profiles (id) on delete set null,
  room_code text not null default '',
  room_status text not null default 'lobby'
    check (room_status in ('lobby', 'active', 'paused', 'ended')),
  current_index integer not null default -1,
  settings jsonb not null default '{}'::jsonb,
  solo boolean not null default false,
  mode text not null default 'individual'
    check (mode in ('individual', 'team', 'solo')),
  status text not null default 'active'
    check (status in ('active', 'ended')),
  quiz_snapshot jsonb not null default '{}'::jsonb,
  team_results jsonb not null default '[]'::jsonb,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  end_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists live_sessions_room_idx
  on public.live_sessions (room_id, started_at desc);
create index if not exists live_sessions_quiz_idx
  on public.live_sessions (quiz_id, started_at desc);
create index if not exists live_sessions_host_idx
  on public.live_sessions (host_id, started_at desc);

drop trigger if exists live_sessions_touch on public.live_sessions;
create trigger live_sessions_touch before update on public.live_sessions
  for each row execute function public.touch_updated_at();

create or replace function public.sync_live_session_from_session()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
begin
  if tg_op = 'DELETE' then
    delete from public.live_sessions where id = old.id;
    return old;
  end if;

  if new.room_id is not null then
    select * into v_room from public.rooms where id = new.room_id;
  end if;

  insert into public.live_sessions (
    id, room_id, quiz_id, host_id, room_code, room_status, current_index,
    settings, solo, mode, status, quiz_snapshot, team_results,
    started_at, ended_at, end_reason
  )
  values (
    new.id, new.room_id, new.quiz_id, new.host_id,
    coalesce(v_room.code, ''),
    coalesce(v_room.status, 'lobby'),
    coalesce(v_room.current_index, -1),
    coalesce(v_room.settings, '{}'::jsonb),
    coalesce(v_room.solo, false),
    new.mode, new.status, new.quiz_snapshot, new.team_results,
    new.started_at, new.ended_at, new.end_reason
  )
  on conflict (id) do update set
    room_id = excluded.room_id,
    quiz_id = excluded.quiz_id,
    host_id = excluded.host_id,
    room_code = excluded.room_code,
    room_status = excluded.room_status,
    current_index = excluded.current_index,
    settings = excluded.settings,
    solo = excluded.solo,
    mode = excluded.mode,
    status = excluded.status,
    quiz_snapshot = excluded.quiz_snapshot,
    team_results = excluded.team_results,
    started_at = excluded.started_at,
    ended_at = excluded.ended_at,
    end_reason = excluded.end_reason,
    updated_at = now();

  return null;
end;
$$;

drop trigger if exists sessions_sync_live_view on public.sessions;
create trigger sessions_sync_live_view
  after insert or update or delete on public.sessions
  for each row execute function public.sync_live_session_from_session();

create or replace function public.sync_live_session_from_room()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    update public.live_sessions
       set room_code = '', room_status = 'ended', updated_at = now()
     where room_id = old.id;
    return old;
  end if;

  update public.live_sessions
     set room_code = new.code,
         room_status = new.status,
         current_index = new.current_index,
         settings = new.settings,
         solo = new.solo,
         updated_at = now()
   where room_id = new.id;

  return null;
end;
$$;

drop trigger if exists rooms_sync_live_view on public.rooms;
create trigger rooms_sync_live_view
  after insert or update of code, status, current_index, settings, solo on public.rooms
  for each row execute function public.sync_live_session_from_room();

insert into public.live_sessions (
  id, room_id, quiz_id, host_id, room_code, room_status, current_index,
  settings, solo, mode, status, quiz_snapshot, team_results,
  started_at, ended_at, end_reason
)
select
  s.id, s.room_id, s.quiz_id, s.host_id, coalesce(r.code, ''),
  coalesce(r.status, 'lobby'), coalesce(r.current_index, -1),
  coalesce(r.settings, '{}'::jsonb), coalesce(r.solo, false),
  s.mode, s.status, s.quiz_snapshot, s.team_results,
  s.started_at, s.ended_at, s.end_reason
from public.sessions s
left join public.rooms r on r.id = s.room_id
on conflict (id) do update set
  room_id = excluded.room_id,
  quiz_id = excluded.quiz_id,
  host_id = excluded.host_id,
  room_code = excluded.room_code,
  room_status = excluded.room_status,
  current_index = excluded.current_index,
  settings = excluded.settings,
  solo = excluded.solo,
  mode = excluded.mode,
  status = excluded.status,
  quiz_snapshot = excluded.quiz_snapshot,
  team_results = excluded.team_results,
  started_at = excluded.started_at,
  ended_at = excluded.ended_at,
  end_reason = excluded.end_reason,
  updated_at = now();

-- ═══════════════════════════════════════════════════════════════
-- 5. team_members
-- ═══════════════════════════════════════════════════════════════
create table if not exists public.team_members (
  id text primary key references public.participants (id) on delete cascade,
  team_id text not null references public.teams (id) on delete cascade,
  room_id text not null references public.rooms (id) on delete cascade,
  participant_id text not null references public.participants (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete set null,
  name text not null,
  avatar_url text not null default '',
  score integer not null default 0,
  is_host boolean not null default false,
  joined_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists team_members_team_idx
  on public.team_members (team_id, score desc);
create index if not exists team_members_room_idx
  on public.team_members (room_id);

drop trigger if exists team_members_touch on public.team_members;
create trigger team_members_touch before update on public.team_members
  for each row execute function public.touch_updated_at();

create or replace function public.sync_team_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.team_members where id = old.id;
    return old;
  end if;

  if new.team_id is null then
    delete from public.team_members where id = new.id;
    return null;
  end if;

  insert into public.team_members (
    id, team_id, room_id, participant_id, user_id, name, avatar_url,
    score, is_host, joined_at
  )
  values (
    new.id, new.team_id, new.room_id, new.id, new.user_id, new.name,
    new.avatar_url, new.score, new.is_host, new.joined_at
  )
  on conflict (id) do update set
    team_id = excluded.team_id,
    room_id = excluded.room_id,
    participant_id = excluded.participant_id,
    user_id = excluded.user_id,
    name = excluded.name,
    avatar_url = excluded.avatar_url,
    score = excluded.score,
    is_host = excluded.is_host,
    joined_at = excluded.joined_at,
    updated_at = now();

  return null;
end;
$$;

drop trigger if exists participants_sync_team_members on public.participants;
create trigger participants_sync_team_members
  after insert or update or delete on public.participants
  for each row execute function public.sync_team_member();

insert into public.team_members (
  id, team_id, room_id, participant_id, user_id, name, avatar_url,
  score, is_host, joined_at
)
select p.id, p.team_id, p.room_id, p.id, p.user_id, p.name, p.avatar_url,
       p.score, p.is_host, p.joined_at
from public.participants p
where p.team_id is not null
on conflict (id) do update set
  team_id = excluded.team_id,
  room_id = excluded.room_id,
  user_id = excluded.user_id,
  name = excluded.name,
  avatar_url = excluded.avatar_url,
  score = excluded.score,
  is_host = excluded.is_host,
  joined_at = excluded.joined_at,
  updated_at = now();

-- ═══════════════════════════════════════════════════════════════
-- 6. notifications
-- ═══════════════════════════════════════════════════════════════
create table if not exists public.notifications (
  id text primary key references public.activity (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null,
  message text not null,
  entity_id text,
  is_read boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notifications_user_idx
  on public.notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx
  on public.notifications (user_id) where not is_read;

drop trigger if exists notifications_touch on public.notifications;
create trigger notifications_touch before update on public.notifications
  for each row execute function public.touch_updated_at();

create or replace function public.sync_notification_from_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.notifications where id = old.id;
    return old;
  end if;

  insert into public.notifications (id, user_id, type, message, entity_id)
  values (new.id, new.user_id, new.type, new.message, new.entity_id)
  on conflict (id) do update set
    user_id = excluded.user_id,
    type = excluded.type,
    message = excluded.message,
    entity_id = excluded.entity_id,
    updated_at = now();

  return null;
end;
$$;

drop trigger if exists activity_sync_notifications on public.activity;
create trigger activity_sync_notifications
  after insert or update or delete on public.activity
  for each row execute function public.sync_notification_from_activity();

insert into public.notifications (id, user_id, type, message, entity_id)
select a.id, a.user_id, a.type, a.message, a.entity_id
from public.activity a
on conflict (id) do update set
  user_id = excluded.user_id,
  type = excluded.type,
  message = excluded.message,
  entity_id = excluded.entity_id,
  updated_at = now();

-- A user may only mark their own notifications read; they cannot rewrite the
-- audit-style payload that came from activity.
create or replace function public.notifications_lock_identity()
returns trigger
language plpgsql
as $$
begin
  -- Nested updates from activity_sync_notifications are trusted.
  if pg_trigger_depth() > 1 then return new; end if;
  if new.user_id is distinct from old.user_id
     or new.type is distinct from old.type
     or new.message is distinct from old.message
     or new.entity_id is distinct from old.entity_id then
    raise exception 'Notification content cannot be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists notifications_lock_identity on public.notifications;
create trigger notifications_lock_identity before update on public.notifications
  for each row execute function public.notifications_lock_identity();

-- ── Notification RPCs (used by the shared browser client) ──────
create or replace function public.list_notifications(
  p_limit integer default 20,
  p_unread_only boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(n) order by n.created_at desc), '[]'::jsonb)
  from (
    select * from public.notifications
     where user_id = auth.uid()
       and (not coalesce(p_unread_only, false) or not is_read)
     order by created_at desc
     limit greatest(1, least(100, coalesce(p_limit, 20)))
  ) n;
$$;

create or replace function public.unread_notification_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int from public.notifications
   where user_id = auth.uid() and not is_read;
$$;

create or replace function public.mark_notification_read(p_notification_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.notifications;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  update public.notifications
     set is_read = true
   where id = p_notification_id and user_id = auth.uid()
  returning * into v_row;
  if not found then
    raise exception 'Notification not found.' using errcode = 'P0002';
  end if;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.mark_all_notifications_read()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  update public.notifications
     set is_read = true
   where user_id = auth.uid() and not is_read;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.list_notifications(integer, boolean) from public;
revoke all on function public.unread_notification_count() from public;
revoke all on function public.mark_notification_read(text) from public;
revoke all on function public.mark_all_notifications_read() from public;

grant execute on function public.list_notifications(integer, boolean) to authenticated;
grant execute on function public.unread_notification_count() to authenticated;
grant execute on function public.mark_notification_read(text) to authenticated;
grant execute on function public.mark_all_notifications_read() to authenticated;

-- ═══════════════════════════════════════════════════════════════
-- Row Level Security
-- ═══════════════════════════════════════════════════════════════
alter table public.quiz_options enable row level security;
alter table public.quiz_attempts enable row level security;
alter table public.room_participants enable row level security;
alter table public.live_sessions enable row level security;
alter table public.team_members enable row level security;
alter table public.notifications enable row level security;

-- quiz_options: the owner manages options; correctness is never public here.
-- Public question payloads still come from get_quiz()/room_state_json().
drop policy if exists quiz_options_select_owner on public.quiz_options;
create policy quiz_options_select_owner on public.quiz_options
  for select using (
    public.quiz_owner_id_for_question(question_id) = auth.uid()
  );

drop policy if exists quiz_options_insert_owner on public.quiz_options;
create policy quiz_options_insert_owner on public.quiz_options
  for insert with check (
    public.quiz_owner_id_for_question(question_id) = auth.uid()
  );

drop policy if exists quiz_options_update_owner on public.quiz_options;
create policy quiz_options_update_owner on public.quiz_options
  for update using (
    public.quiz_owner_id_for_question(question_id) = auth.uid()
  ) with check (
    public.quiz_owner_id_for_question(question_id) = auth.uid()
  );

drop policy if exists quiz_options_delete_owner on public.quiz_options;
create policy quiz_options_delete_owner on public.quiz_options
  for delete using (
    public.quiz_owner_id_for_question(question_id) = auth.uid()
  );

-- quiz_attempts: readable only by the player or the quiz creator. Writes are
-- authoritative (results/finalize_session), never client-controlled.
drop policy if exists quiz_attempts_select_authorized on public.quiz_attempts;
create policy quiz_attempts_select_authorized on public.quiz_attempts
  for select using (
    auth.uid() is not null and (
      user_id = auth.uid()
      or public.quiz_owner_id(quiz_id) = auth.uid()
    )
  );

drop policy if exists quiz_attempts_insert_system_only on public.quiz_attempts;
create policy quiz_attempts_insert_system_only on public.quiz_attempts as restrictive
  for insert with check (false);

drop policy if exists quiz_attempts_update_system_only on public.quiz_attempts;
create policy quiz_attempts_update_system_only on public.quiz_attempts as restrictive
  for update using (false) with check (false);

drop policy if exists quiz_attempts_delete_system_only on public.quiz_attempts;
create policy quiz_attempts_delete_system_only on public.quiz_attempts as restrictive
  for delete using (false);

-- room_participants: no token column exists, and private/solo rooms are hidden
-- from strangers. Hosts and signed-in participants can read their room.
drop policy if exists room_participants_select_authorized on public.room_participants;
create policy room_participants_select_authorized on public.room_participants
  for select using (public.can_read_room(room_id));

drop policy if exists room_participants_insert_system_only on public.room_participants;
create policy room_participants_insert_system_only on public.room_participants as restrictive
  for insert with check (false);

drop policy if exists room_participants_update_system_only on public.room_participants;
create policy room_participants_update_system_only on public.room_participants as restrictive
  for update using (false) with check (false);

drop policy if exists room_participants_delete_system_only on public.room_participants;
create policy room_participants_delete_system_only on public.room_participants as restrictive
  for delete using (false);

-- live_sessions: same room visibility rule as participants.
drop policy if exists live_sessions_select_authorized on public.live_sessions;
create policy live_sessions_select_authorized on public.live_sessions
  for select using (
    (room_id is not null and public.can_read_room(room_id))
    or auth.uid() = host_id
  );

drop policy if exists live_sessions_insert_system_only on public.live_sessions;
create policy live_sessions_insert_system_only on public.live_sessions as restrictive
  for insert with check (false);

drop policy if exists live_sessions_update_system_only on public.live_sessions;
create policy live_sessions_update_system_only on public.live_sessions as restrictive
  for update using (false) with check (false);

drop policy if exists live_sessions_delete_system_only on public.live_sessions;
create policy live_sessions_delete_system_only on public.live_sessions as restrictive
  for delete using (false);

-- team_members: tied to room visibility, not globally public.
drop policy if exists team_members_select_authorized on public.team_members;
create policy team_members_select_authorized on public.team_members
  for select using (public.can_read_room(room_id));

drop policy if exists team_members_insert_system_only on public.team_members;
create policy team_members_insert_system_only on public.team_members as restrictive
  for insert with check (false);

drop policy if exists team_members_update_system_only on public.team_members;
create policy team_members_update_system_only on public.team_members as restrictive
  for update using (false) with check (false);

drop policy if exists team_members_delete_system_only on public.team_members;
create policy team_members_delete_system_only on public.team_members as restrictive
  for delete using (false);

-- notifications: strictly personal.
drop policy if exists notifications_select_own on public.notifications;
create policy notifications_select_own on public.notifications
  for select using (auth.uid() = user_id);

drop policy if exists notifications_insert_own on public.notifications;
create policy notifications_insert_own on public.notifications
  for insert with check (auth.uid() = user_id);

drop policy if exists notifications_update_own on public.notifications;
create policy notifications_update_own on public.notifications
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists notifications_delete_own on public.notifications;
create policy notifications_delete_own on public.notifications
  for delete using (auth.uid() = user_id);

-- ── Explicit policies for the original tables ──────────────────
-- These preserve the shipped behaviour while making every command deliberate.
-- SECURITY DEFINER RPCs bypass RLS, so no gameplay write is affected.

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles
  for insert with check (auth.uid() = id);

drop policy if exists profiles_delete_none on public.profiles;
create policy profiles_delete_none on public.profiles as restrictive
  for delete using (false);

-- Tighten the original "anyone can read rooms/teams" policies. The browser uses
-- sanitised RPCs, so direct table reads are limited to rooms a caller may see.
drop policy if exists rooms_select_all on public.rooms;
create policy rooms_select_authorized on public.rooms
  for select using (public.can_read_room(id));

drop policy if exists teams_select_all on public.teams;
create policy teams_select_authorized on public.teams
  for select using (public.can_read_room(room_id));

drop policy if exists questions_owner_all on public.questions;
drop policy if exists questions_select_owner on public.questions;
create policy questions_select_owner on public.questions
  for select using (
    public.quiz_owner_id(quiz_id) = auth.uid()
  );
drop policy if exists questions_insert_owner on public.questions;
create policy questions_insert_owner on public.questions
  for insert with check (
    public.quiz_owner_id(quiz_id) = auth.uid()
  );
drop policy if exists questions_update_owner on public.questions;
create policy questions_update_owner on public.questions
  for update using (
    public.quiz_owner_id(quiz_id) = auth.uid()
  ) with check (
    public.quiz_owner_id(quiz_id) = auth.uid()
  );
drop policy if exists questions_delete_owner on public.questions;
create policy questions_delete_owner on public.questions
  for delete using (
    public.quiz_owner_id(quiz_id) = auth.uid()
  );

drop policy if exists templates_insert_system_only on public.templates;
create policy templates_insert_system_only on public.templates as restrictive
  for insert with check (false);
drop policy if exists templates_update_system_only on public.templates;
create policy templates_update_system_only on public.templates as restrictive
  for update using (false) with check (false);
drop policy if exists templates_delete_system_only on public.templates;
create policy templates_delete_system_only on public.templates as restrictive
  for delete using (false);

drop policy if exists rooms_insert_rpc_only on public.rooms;
create policy rooms_insert_rpc_only on public.rooms as restrictive
  for insert with check (false);
drop policy if exists rooms_update_rpc_only on public.rooms;
create policy rooms_update_rpc_only on public.rooms as restrictive
  for update using (false) with check (false);
drop policy if exists rooms_delete_rpc_only on public.rooms;
create policy rooms_delete_rpc_only on public.rooms as restrictive
  for delete using (false);

drop policy if exists teams_insert_rpc_only on public.teams;
create policy teams_insert_rpc_only on public.teams as restrictive
  for insert with check (false);
drop policy if exists teams_update_rpc_only on public.teams;
create policy teams_update_rpc_only on public.teams as restrictive
  for update using (false) with check (false);
drop policy if exists teams_delete_rpc_only on public.teams;
create policy teams_delete_rpc_only on public.teams as restrictive
  for delete using (false);

drop policy if exists participants_select_none on public.participants;
create policy participants_select_none on public.participants as restrictive
  for select using (false);
drop policy if exists participants_insert_rpc_only on public.participants;
create policy participants_insert_rpc_only on public.participants as restrictive
  for insert with check (false);
drop policy if exists participants_update_rpc_only on public.participants;
create policy participants_update_rpc_only on public.participants as restrictive
  for update using (false) with check (false);
drop policy if exists participants_delete_rpc_only on public.participants;
create policy participants_delete_rpc_only on public.participants as restrictive
  for delete using (false);

drop policy if exists sessions_insert_rpc_only on public.sessions;
create policy sessions_insert_rpc_only on public.sessions as restrictive
  for insert with check (false);
drop policy if exists sessions_update_rpc_only on public.sessions;
create policy sessions_update_rpc_only on public.sessions as restrictive
  for update using (false) with check (false);
drop policy if exists sessions_delete_rpc_only on public.sessions;
create policy sessions_delete_rpc_only on public.sessions as restrictive
  for delete using (false);

drop policy if exists session_questions_select_none on public.session_questions;
create policy session_questions_select_none on public.session_questions as restrictive
  for select using (false);
drop policy if exists session_questions_insert_rpc_only on public.session_questions;
create policy session_questions_insert_rpc_only on public.session_questions as restrictive
  for insert with check (false);
drop policy if exists session_questions_update_rpc_only on public.session_questions;
create policy session_questions_update_rpc_only on public.session_questions as restrictive
  for update using (false) with check (false);
drop policy if exists session_questions_delete_rpc_only on public.session_questions;
create policy session_questions_delete_rpc_only on public.session_questions as restrictive
  for delete using (false);

drop policy if exists answers_select_none on public.answers;
create policy answers_select_none on public.answers as restrictive
  for select using (false);
drop policy if exists answers_insert_rpc_only on public.answers;
create policy answers_insert_rpc_only on public.answers as restrictive
  for insert with check (false);
drop policy if exists answers_update_rpc_only on public.answers;
create policy answers_update_rpc_only on public.answers as restrictive
  for update using (false) with check (false);
drop policy if exists answers_delete_rpc_only on public.answers;
create policy answers_delete_rpc_only on public.answers as restrictive
  for delete using (false);

drop policy if exists results_select_none on public.results;
create policy results_select_none on public.results as restrictive
  for select using (false);
drop policy if exists results_insert_rpc_only on public.results;
create policy results_insert_rpc_only on public.results as restrictive
  for insert with check (false);
drop policy if exists results_update_rpc_only on public.results;
create policy results_update_rpc_only on public.results as restrictive
  for update using (false) with check (false);
drop policy if exists results_delete_rpc_only on public.results;
create policy results_delete_rpc_only on public.results as restrictive
  for delete using (false);

drop policy if exists activity_insert_system_only on public.activity;
create policy activity_insert_system_only on public.activity as restrictive
  for insert with check (false);
drop policy if exists activity_update_system_only on public.activity;
create policy activity_update_system_only on public.activity as restrictive
  for update using (false) with check (false);
drop policy if exists activity_delete_system_only on public.activity;
create policy activity_delete_system_only on public.activity as restrictive
  for delete using (false);

-- ── Table privileges (RLS still applies) ───────────────────────
revoke all on public.quiz_options from anon, authenticated;
grant select, insert, update, delete on public.quiz_options to authenticated;

revoke all on public.quiz_attempts from anon, authenticated;
grant select on public.quiz_attempts to authenticated;

revoke all on public.room_participants from anon, authenticated;
grant select on public.room_participants to anon, authenticated;

revoke all on public.live_sessions from anon, authenticated;
grant select on public.live_sessions to anon, authenticated;

revoke all on public.team_members from anon, authenticated;
grant select on public.team_members to anon, authenticated;

revoke all on public.notifications from anon, authenticated;
grant select, insert, update, delete on public.notifications to authenticated;
