-- ═══════════════════════════════════════════════════════════════
-- MD LABS QUIZ — core schema
-- Run with: supabase db push
-- ═══════════════════════════════════════════════════════════════
create extension if not exists pgcrypto;

-- ── Helpers ────────────────────────────────────────────────────
create or replace function public.new_id(prefix text)
returns text
language sql
volatile
as $$
  select prefix || '_' || replace(gen_random_uuid()::text, '-', '');
$$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ── Profiles ───────────────────────────────────────────────────
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text not null default 'Quiz creator',
  bio text not null default '',
  avatar_url text not null default '',
  role text not null default 'creator',
  theme_preference text not null default 'system'
    check (theme_preference in ('light', 'dark', 'system')),
  email_verified boolean not null default false,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_display_name_len check (char_length(display_name) between 2 and 40),
  constraint profiles_bio_len check (char_length(bio) <= 280)
);

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, email_verified)
  values (
    new.id,
    coalesce(new.email, ''),
    left(coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), split_part(coalesce(new.email, 'player'), '@', 1), 'Quiz creator'), 40),
    new.email_confirmed_at is not null
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.handle_user_updated()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles
     set email = coalesce(new.email, email),
         email_verified = new.email_confirmed_at is not null
   where id = new.id;
  return new;
end;
$$;

drop trigger if exists on_auth_user_updated on auth.users;
create trigger on_auth_user_updated
  after update on auth.users
  for each row execute function public.handle_user_updated();

-- ── Quizzes ────────────────────────────────────────────────────
create table if not exists public.quizzes (
  id text primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  description text not null default '',
  category text not null default 'General',
  cover_image text not null default '',
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  status text not null default 'draft' check (status in ('draft', 'published')),
  settings jsonb not null default '{}'::jsonb,
  question_count integer not null default 0,
  total_points integer not null default 0,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint quizzes_title_len check (char_length(title) between 3 and 120),
  constraint quizzes_description_len check (char_length(description) <= 600)
);

create index if not exists quizzes_owner_idx on public.quizzes (owner_id, updated_at desc);
create index if not exists quizzes_public_idx on public.quizzes (status, visibility, published_at desc);
create index if not exists quizzes_category_idx on public.quizzes (category);

drop trigger if exists quizzes_touch on public.quizzes;
create trigger quizzes_touch before update on public.quizzes
  for each row execute function public.touch_updated_at();

-- ── Questions ──────────────────────────────────────────────────
-- Correct answers live in `correct_option_ids` / `accepted_answers`, never in
-- the publicly readable `options` payload. RPCs decide what to expose.
create table if not exists public.questions (
  id text primary key,
  quiz_id text not null references public.quizzes (id) on delete cascade,
  type text not null default 'mcq' check (type in ('mcq', 'truefalse', 'short', 'image')),
  prompt text not null default 'Untitled question',
  image_url text not null default '',
  time_limit integer not null default 20 check (time_limit between 5 and 120),
  points integer not null default 1000 check (points between 100 and 2000),
  position integer not null default 0,
  options jsonb not null default '[]'::jsonb,
  correct_option_ids text[] not null default '{}',
  accepted_answers text[] not null default '{}',
  explanation text not null default '',
  created_at timestamptz not null default now(),
  constraint questions_prompt_len check (char_length(prompt) <= 300)
);

create index if not exists questions_quiz_idx on public.questions (quiz_id, position);

-- Keep the denormalised counters accurate.
create or replace function public.refresh_quiz_counters()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target text := coalesce(new.quiz_id, old.quiz_id);
begin
  update public.quizzes q
     set question_count = (select count(*) from public.questions x where x.quiz_id = target),
         total_points = coalesce((select sum(x.points) from public.questions x where x.quiz_id = target), 0)
   where q.id = target;
  return coalesce(new, old);
end;
$$;

drop trigger if exists questions_counters on public.questions;
create trigger questions_counters
  after insert or update or delete on public.questions
  for each row execute function public.refresh_quiz_counters();

-- ── Templates ──────────────────────────────────────────────────
create table if not exists public.templates (
  id text primary key,
  title text not null,
  description text not null default '',
  category text not null default 'General',
  icon text not null default 'zap',
  questions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

-- ── Rooms & teams ──────────────────────────────────────────────
create table if not exists public.rooms (
  id text primary key,
  code text not null unique,
  quiz_id text references public.quizzes (id) on delete set null,
  host_id uuid references public.profiles (id) on delete set null,
  status text not null default 'lobby' check (status in ('lobby', 'active', 'paused', 'ended')),
  current_index integer not null default -1,
  session_id text,
  settings jsonb not null default '{}'::jsonb,
  solo boolean not null default false,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz,
  paused_at timestamptz
);

create index if not exists rooms_code_idx on public.rooms (code);
create index if not exists rooms_host_idx on public.rooms (host_id, created_at desc);

create table if not exists public.teams (
  id text primary key,
  room_id text not null references public.rooms (id) on delete cascade,
  name text not null,
  color text not null default '#2563EB',
  created_at timestamptz not null default now()
);

create index if not exists teams_room_idx on public.teams (room_id);

-- ── Participants ───────────────────────────────────────────────
create table if not exists public.participants (
  id text primary key,
  room_id text not null references public.rooms (id) on delete cascade,
  session_id text,
  user_id uuid references public.profiles (id) on delete set null,
  name text not null,
  avatar_url text not null default '',
  token text not null,
  score integer not null default 0,
  team_id text references public.teams (id) on delete set null,
  ready boolean not null default false,
  connected boolean not null default true,
  is_host boolean not null default false,
  joined_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create index if not exists participants_room_idx on public.participants (room_id, score desc);
create index if not exists participants_session_idx on public.participants (session_id);
create index if not exists participants_user_idx on public.participants (user_id);

-- ── Sessions ───────────────────────────────────────────────────
create table if not exists public.sessions (
  id text primary key,
  room_id text references public.rooms (id) on delete set null,
  quiz_id text references public.quizzes (id) on delete set null,
  host_id uuid references public.profiles (id) on delete set null,
  mode text not null default 'individual' check (mode in ('individual', 'team')),
  status text not null default 'active' check (status in ('active', 'ended')),
  quiz_snapshot jsonb not null default '{}'::jsonb,
  team_results jsonb not null default '[]'::jsonb,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  end_reason text
);

create index if not exists sessions_quiz_idx on public.sessions (quiz_id, started_at desc);
create index if not exists sessions_host_idx on public.sessions (host_id, started_at desc);
create index if not exists sessions_room_idx on public.sessions (room_id);

create table if not exists public.session_questions (
  id text primary key,
  session_id text not null references public.sessions (id) on delete cascade,
  question_id text,
  index integer not null default 0,
  status text not null default 'pending' check (status in ('pending', 'open', 'closed')),
  started_at timestamptz,
  ends_at timestamptz,
  closed_at timestamptz,
  question_snapshot jsonb not null default '{}'::jsonb
);

create unique index if not exists session_questions_unique_idx
  on public.session_questions (session_id, index);

-- ── Answers & results ──────────────────────────────────────────
create table if not exists public.answers (
  id text primary key,
  session_id text not null references public.sessions (id) on delete cascade,
  session_question_id text not null references public.session_questions (id) on delete cascade,
  participant_id text not null references public.participants (id) on delete cascade,
  answer_option_id text,
  answer_text text not null default '',
  is_correct boolean not null default false,
  points integer not null default 0,
  time_ms integer not null default 0,
  created_at timestamptz not null default now(),
  constraint answers_one_per_question unique (session_question_id, participant_id)
);

create index if not exists answers_session_idx on public.answers (session_id);
create index if not exists answers_participant_idx on public.answers (participant_id);

create table if not exists public.results (
  id text primary key,
  session_id text not null references public.sessions (id) on delete cascade,
  participant_id text not null references public.participants (id) on delete cascade,
  name text not null,
  avatar_url text not null default '',
  team_id text,
  score integer not null default 0,
  correct_count integer not null default 0,
  answered_count integer not null default 0,
  total_questions integer not null default 0,
  accuracy integer not null default 0,
  avg_time_ms integer not null default 0,
  rank integer not null default 0,
  team_rank integer,
  created_at timestamptz not null default now(),
  constraint results_one_per_participant unique (session_id, participant_id)
);

create index if not exists results_session_idx on public.results (session_id, rank);

-- ── Activity feed ──────────────────────────────────────────────
create table if not exists public.activity (
  id text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null,
  message text not null,
  entity_id text,
  created_at timestamptz not null default now()
);

create index if not exists activity_user_idx on public.activity (user_id, created_at desc);

-- ═══════════════════════════════════════════════════════════════
-- Row Level Security
-- ═══════════════════════════════════════════════════════════════
alter table public.profiles enable row level security;
alter table public.quizzes enable row level security;
alter table public.questions enable row level security;
alter table public.templates enable row level security;
alter table public.rooms enable row level security;
alter table public.teams enable row level security;
alter table public.participants enable row level security;
alter table public.sessions enable row level security;
alter table public.session_questions enable row level security;
alter table public.answers enable row level security;
alter table public.results enable row level security;
alter table public.activity enable row level security;

-- Profiles: you may read your own row directly. Public creator data is exposed
-- through the get_profile() RPC, which omits email addresses for other people.
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select using (auth.uid() = id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

-- Quizzes: owners have full access; everyone can read published public quizzes.
drop policy if exists quizzes_select_public on public.quizzes;
create policy quizzes_select_public on public.quizzes
  for select using (
    (status = 'published' and visibility = 'public') or auth.uid() = owner_id
  );

drop policy if exists quizzes_insert_own on public.quizzes;
create policy quizzes_insert_own on public.quizzes
  for insert with check (auth.uid() = owner_id);

drop policy if exists quizzes_update_own on public.quizzes;
create policy quizzes_update_own on public.quizzes
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists quizzes_delete_own on public.quizzes;
create policy quizzes_delete_own on public.quizzes
  for delete using (auth.uid() = owner_id);

-- Questions: owner only. Correct answers must never be public.
drop policy if exists questions_owner_all on public.questions;
create policy questions_owner_all on public.questions
  for all using (
    exists (select 1 from public.quizzes q where q.id = quiz_id and q.owner_id = auth.uid())
  ) with check (
    exists (select 1 from public.quizzes q where q.id = quiz_id and q.owner_id = auth.uid())
  );

-- Templates: public read, service-role writes only.
drop policy if exists templates_select_all on public.templates;
create policy templates_select_all on public.templates
  for select using (true);

-- Rooms: readable by anyone with the code (the code is the secret). Writes go
-- through RPCs / Edge Functions.
drop policy if exists rooms_select_all on public.rooms;
create policy rooms_select_all on public.rooms
  for select using (true);

drop policy if exists teams_select_all on public.teams;
create policy teams_select_all on public.teams
  for select using (true);

-- Participants are never read directly: the row holds a secret rejoin token.
-- All room/leaderboard reads go through get_room_state(), which strips it.
drop policy if exists participants_select_all on public.participants;

-- Sessions and answers stay private; reads go through RPCs / Edge Functions.
drop policy if exists sessions_select_host on public.sessions;
create policy sessions_select_host on public.sessions
  for select using (auth.uid() = host_id);

drop policy if exists activity_select_own on public.activity;
create policy activity_select_own on public.activity
  for select using (auth.uid() = user_id);

-- No direct policies for questions answers/results/session_questions:
-- service role (Edge Functions) and SECURITY DEFINER RPCs handle them.
