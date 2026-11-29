-- ═══════════════════════════════════════════════════════════════
-- MD LABS QUIZ — live room: multi-select, manual progression,
-- server-authoritative deadlines and answer-derived final scores.
--
-- This migration extends the existing engine. It never changes a
-- published quiz, an existing room or a legacy scoring rule: legacy
-- rooms keep auto-advance and single-choice behaviour unless their
-- quiz/template explicitly opts into `manual_progression`.
-- ═══════════════════════════════════════════════════════════════

alter table public.answers
  add column if not exists answer_option_ids text[] not null default '{}',
  add column if not exists unanswered boolean not null default false;

create index if not exists answers_real_question_idx
  on public.answers (session_question_id)
  where not unanswered;

-- Unicode-safe short-answer normalisation, matching the local engine. The
-- legacy ASCII-only version would strip every Arabic character.
create or replace function public.normalize_answer(p_value text)
returns text
language sql
immutable
as $$
  select btrim(regexp_replace(lower(coalesce(p_value, '')), '[^\p{L}\p{N}]+', ' ', 'g'));
$$;

-- ── Shared helpers ─────────────────────────────────────────────

create or replace function public.record_unanswered_answers(
  p_session_id text,
  p_sq_id text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
begin
  insert into public.answers (
    id, session_id, session_question_id, participant_id,
    answer_option_id, answer_option_ids, answer_text,
    is_correct, points, time_ms, unanswered
  )
  select
    public.new_id('ans'),
    p_session_id,
    p_sq_id,
    p.id,
    null,
    '{}'::text[],
    '—',
    false,
    0,
    0,
    true
  from public.participants p
  where p.room_id = (select room_id from public.sessions where id = p_session_id)
    and not exists (
      select 1 from public.answers a
      where a.session_question_id = p_sq_id and a.participant_id = p.id
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

alter function public.record_unanswered_answers(text, text)
  set search_path = public, pg_temp;

-- A participant joining an active room must receive the session id so that
-- unanswered questions are recorded for them too.
create or replace function public.participants_sync_session()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.session_id is null then
    select session_id into new.session_id from public.rooms where id = new.room_id;
  end if;
  return new;
end;
$$;

drop trigger if exists participants_sync_session on public.participants;
create trigger participants_sync_session
  before insert on public.participants
  for each row execute function public.participants_sync_session();

-- Repair participants created before the trigger existed.
update public.participants p
   set session_id = r.session_id
  from public.rooms r
 where p.room_id = r.id
   and p.session_id is null;

-- Answers are not publicly selectable. Touching the room row emits the
-- existing Realtime signal without exposing any answer data.
create or replace function public.touch_room_for_answer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session_id text;
begin
  if tg_op = 'DELETE' then
    v_session_id := old.session_id;
  else
    v_session_id := new.session_id;
  end if;

  -- Derive the room from the session so the signal still fires when a
  -- participant is removed before the answer row is deleted.
  update public.rooms r
     set updated_at = now()
   where r.id = (select room_id from public.sessions where id = v_session_id);
  return null;
end;
$$;

drop trigger if exists answers_touch_room on public.answers;
create trigger answers_touch_room
  after insert or update or delete on public.answers
  for each row execute function public.touch_room_for_answer();

-- ── Settings ───────────────────────────────────────────────────

create or replace function public.normalize_room_settings(p_settings jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'mode', case when p_settings ->> 'mode' = 'team' then 'team' else 'individual' end,
    'team_count', least(4, greatest(2, coalesce((p_settings ->> 'team_count')::int, 2))),
    'manual_progression', coalesce((p_settings ->> 'manual_progression')::boolean, false),
    'auto_advance', case
      when coalesce((p_settings ->> 'manual_progression')::boolean, false) then false
      else coalesce((p_settings ->> 'auto_advance')::boolean, true)
    end,
    'show_leaderboard', coalesce((p_settings ->> 'show_leaderboard')::boolean, true),
    'allow_late_join', coalesce((p_settings ->> 'allow_late_join')::boolean, true),
    'reveal_seconds', least(15, greatest(3, coalesce((p_settings ->> 'reveal_seconds')::int, 6))),
    'lang', coalesce(nullif(p_settings ->> 'lang', ''), 'en')
  );
$$;

-- ── Templates: array answer keys ──────────────────────────────

create or replace function public.create_quiz_from_template(p_template_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tpl public.templates;
  v_payload jsonb;
  v_q jsonb;
  v_opts jsonb;
  v_correct_positions int[];
  v_i int;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  select * into v_tpl from public.templates where id = p_template_id;
  if not found then
    raise exception 'Template not found.' using errcode = 'P0002';
  end if;

  v_payload := jsonb_build_object(
    'title', v_tpl.title,
    'description', v_tpl.description,
    'category', v_tpl.category,
    'visibility', 'private',
    'status', 'draft',
    'cover_image', '',
    'settings', case
      when v_tpl.id = 'tpl_aids_ar' then jsonb_build_object(
        'auto_advance', false,
        'manual_progression', true,
        'default_time_limit', 20,
        'lang', 'ar'
      )
      else '{}'::jsonb
    end,
    'questions', '[]'::jsonb
  );

  for v_i, v_q in
    select ord, q
    from jsonb_array_elements(v_tpl.questions) with ordinality as t(q, ord)
  loop
    if jsonb_typeof(v_q -> 'correct') = 'array' then
      select coalesce(array_agg(value::int), '{}'::int[])
        into v_correct_positions
        from jsonb_array_elements_text(v_q -> 'correct') as t(value);
    else
      v_correct_positions := array[coalesce((v_q ->> 'correct')::int, 0)];
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
             'id', 'tpl_q' || v_i || '_o' || ord,
             'text', opt,
             'is_correct', (ord - 1) = any (v_correct_positions)
           ) order by ord), '[]'::jsonb)
      into v_opts
      from jsonb_array_elements_text(coalesce(v_q -> 'options', '[]'::jsonb))
        with ordinality as o(opt, ord);

    v_payload := jsonb_set(
      v_payload,
      '{questions}',
      coalesce(v_payload -> 'questions', '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object(
          'type', coalesce(v_q ->> 'type', 'mcq'),
          'prompt', coalesce(v_q ->> 'prompt', 'Untitled question'),
          'time_limit', coalesce((v_q ->> 'time_limit')::int, 20),
          'points', coalesce((v_q ->> 'points')::int, 1000),
          'options', v_opts,
          'accepted_answers', coalesce(v_q -> 'accepted_answers', '[]'::jsonb),
          'explanation', coalesce(v_q ->> 'explanation', '')
        )
      )
    );
  end loop;

  return public.save_quiz(v_payload);
end;
$$;

-- ── Room lifecycle ────────────────────────────────────────────

create or replace function public.tick_room(p_room_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_sq public.session_questions;
  v_next public.session_questions;
  v_reveal_ms int;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then return false; end if;
  if v_room.status <> 'active' or v_room.session_id is null then return false; end if;

  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = v_room.current_index;
  if not found then return false; end if;

  -- The deadline is the server timestamp. There is no client grace period.
  if v_sq.status = 'open' and v_sq.ends_at is not null and now() >= v_sq.ends_at then
    update public.session_questions
       set status = 'closed', closed_at = now()
     where id = v_sq.id;
    perform public.record_unanswered_answers(v_room.session_id, v_sq.id);
    return true;
  end if;

  -- Manual rooms wait for the host even after the reveal window.
  if v_sq.status = 'closed'
     and not coalesce((v_room.settings ->> 'manual_progression')::boolean, false)
     and coalesce((v_room.settings ->> 'auto_advance')::boolean, true) then
    v_reveal_ms := least(15, greatest(3, coalesce((v_room.settings ->> 'reveal_seconds')::int, 6))) * 1000;

    if now() >= coalesce(v_sq.closed_at, v_sq.ends_at, now())
                + (v_reveal_ms || ' milliseconds')::interval then
      select * into v_next
        from public.session_questions
       where session_id = v_room.session_id and "index" = v_sq."index" + 1;

      if found then
        perform public.open_session_question(p_room_id, v_next."index");
      else
        perform public.finalize_session(p_room_id, 'auto');
      end if;
      return true;
    end if;
  end if;

  return false;
end;
$$;

create or replace function public.close_question_early(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_sq public.session_questions;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from auth.uid() then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status <> 'active' then
    raise exception 'The game is not running.' using errcode = '55000';
  end if;

  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = v_room.current_index and status = 'open';
  if found then
    update public.session_questions
       set status = 'closed', closed_at = now()
     where id = v_sq.id;
    perform public.record_unanswered_answers(v_room.session_id, v_sq.id);
  end if;
  return public.room_state_json(p_room_id, null);
end;
$$;

create or replace function public.advance_question(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_sq public.session_questions;
  v_next public.session_questions;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from auth.uid() then
    raise exception 'Only the host can move the game forward.' using errcode = '42501';
  end if;
  if v_room.status not in ('active', 'paused') then
    raise exception 'The game is not running.' using errcode = '55000';
  end if;

  if v_room.status = 'paused' then
    -- Match the local engine: resuming unpauses without shifting the deadline.
    update public.rooms set status = 'active', paused_at = null where id = p_room_id;
    select * into v_room from public.rooms where id = p_room_id;
  end if;

  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = v_room.current_index;

  if not found then
    return public.room_state_json(p_room_id, null);
  end if;

  if v_sq.status = 'open' then
    update public.session_questions
       set status = 'closed', closed_at = now()
     where id = v_sq.id;
    perform public.record_unanswered_answers(v_room.session_id, v_sq.id);
  else
    select * into v_next
      from public.session_questions
     where session_id = v_room.session_id and "index" = v_sq."index" + 1;
    if found then
      perform public.open_session_question(p_room_id, v_next."index");
    else
      perform public.finalize_session(p_room_id, 'host');
    end if;
  end if;

  return public.room_state_json(p_room_id, null);
end;
$$;

create or replace function public.finalize_session(p_room_id text, p_reason text default 'host')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_session public.sessions;
  v_total int;
  v_teams jsonb;
  v_sq record;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then return; end if;

  if v_room.session_id is null then
    update public.rooms
       set status = 'ended', ended_at = coalesce(ended_at, now())
     where id = p_room_id;
    return;
  end if;

  select * into v_session from public.sessions where id = v_room.session_id;
  if not found then return; end if;

  if v_session.status = 'ended' then
    update public.rooms
       set status = 'ended', ended_at = coalesce(ended_at, now())
     where id = p_room_id;
    return;
  end if;

  update public.session_questions
     set status = 'closed', closed_at = coalesce(closed_at, now())
   where session_id = v_session.id and "index" = v_room.current_index and status = 'open';

  for v_sq in select id from public.session_questions where session_id = v_session.id loop
    perform public.record_unanswered_answers(v_session.id, v_sq.id);
  end loop;

  update public.sessions
     set status = 'ended', ended_at = now(), end_reason = p_reason
   where id = v_session.id;

  update public.rooms
     set status = 'ended', ended_at = now()
   where id = p_room_id;

  select count(*) into v_total
    from public.session_questions where session_id = v_session.id;

  delete from public.results where session_id = v_session.id;

  with computed as (
    select
      p.id, p.name, p.avatar_url, p.team_id,
      coalesce(sum(case when a.unanswered then 0 else a.points end), 0)::int as score,
      count(a.id) filter (where not a.unanswered and a.is_correct)::int as correct_count,
      count(a.id) filter (where not a.unanswered)::int as answered_count,
      case when count(a.id) filter (where not a.unanswered) = 0 then 0
        else round(avg(a.time_ms) filter (where not a.unanswered))::int end as avg_time_ms
    from public.participants p
    left join public.answers a
      on a.participant_id = p.id and a.session_id = v_session.id
    where p.room_id = p_room_id
    group by p.id, p.name, p.avatar_url, p.team_id
  ), ranked as (
    select c.*, rank() over (order by c.score desc, c.name asc) as rank from computed c
  )
  insert into public.results (
    id, session_id, participant_id, name, avatar_url, team_id, score,
    correct_count, answered_count, total_questions, accuracy, avg_time_ms, rank
  )
  select
    public.new_id('res'), v_session.id, r.id, r.name, r.avatar_url, r.team_id,
    r.score, r.correct_count, r.answered_count, v_total,
    case when v_total = 0 then 0 else round(100.0 * r.correct_count / v_total)::int end,
    r.avg_time_ms, r.rank
  from ranked r;

  -- Scores are always derived from stored answers, never from a client total.
  update public.participants p
     set score = r.score
    from public.results r
   where r.participant_id = p.id and r.session_id = v_session.id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'team_id', t.team_id,
      'name', t.name,
      'color', t.color,
      'score', t.score,
      'members', t.members,
      'rank', t.rank
    ) order by t.rank), '[]'::jsonb)
  into v_teams
  from (
    select
      x.team_id, x.name, x.color, x.score, x.members,
      rank() over (order by x.score desc, x.name asc) as rank
    from (
      select
        tm.id as team_id, tm.name, tm.color,
        coalesce(sum(r.score), 0)::int as score,
        count(r.id)::int as members
      from public.teams tm
      left join public.results r
        on r.team_id = tm.id and r.session_id = v_session.id
      where tm.room_id = p_room_id
      group by tm.id, tm.name, tm.color
    ) x
  ) t;

  update public.sessions set team_results = v_teams where id = v_session.id;

  update public.results r
     set team_rank = sub.rank
    from (
      select (t ->> 'team_id') as team_id, (t ->> 'rank')::int as rank
      from jsonb_array_elements(v_teams) t
    ) sub
   where r.session_id = v_session.id and r.team_id = sub.team_id;

  perform public.log_activity(
    v_session.host_id,
    'session_ended',
    'Finished hosting “' || coalesce(v_session.quiz_snapshot ->> 'title', 'a quiz') || '”',
    v_session.id
  );

  insert into public.activity (id, user_id, type, message, entity_id)
  select
    public.new_id('act'),
    p.user_id,
    'session_played',
    'Played “' || coalesce(v_session.quiz_snapshot ->> 'title', 'a quiz')
      || '” — ' || r.score || ' points',
    v_session.id
  from public.participants p
  join public.results r
    on r.participant_id = p.id and r.session_id = v_session.id
  where p.user_id is not null;
end;
$$;

-- ── Server-authoritative answer submission ───────────────────

create or replace function public.submit_answer(
  p_room_id text,
  p_participant_id text,
  p_token text,
  p_answer jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_participant public.participants;
  v_sq public.session_questions;
  v_snapshot jsonb;
  v_existing public.answers;
  v_answer_ids text[] := '{}'::text[];
  v_selected_ids text[] := '{}'::text[];
  v_correct_ids text[] := '{}'::text[];
  v_duplicate_ids text[] := '{}'::text[];
  v_answer_text text := '';
  v_is_correct boolean := false;
  v_base int;
  v_elapsed numeric;
  v_total_ms numeric;
  v_points int := 0;
  v_time_ms int := 0;
  v_score int;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;

  select * into v_participant
    from public.participants
   where id = p_participant_id and room_id = p_room_id
   for update;
  if not found then
    raise exception 'You are not in this room.' using errcode = 'P0002';
  end if;
  if p_token is null or v_participant.token is distinct from p_token then
    raise exception 'Participant session is invalid. Please rejoin.' using errcode = '42501';
  end if;

  if v_room.status = 'paused' then
    raise exception 'The game is paused.' using errcode = '55000';
  end if;
  if v_room.status <> 'active' then
    raise exception 'The question is not open.' using errcode = '55000';
  end if;

  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = v_room.current_index
   for update;
  if not found then
    raise exception 'No question is open.' using errcode = 'P0002';
  end if;
  if v_sq.status <> 'open' then
    raise exception 'This question has already closed.' using errcode = '55000';
  end if;

  select * into v_existing
    from public.answers
   where session_question_id = v_sq.id
     and participant_id = p_participant_id
     and not unanswered;
  if found then
    return jsonb_build_object(
      'duplicate', true,
      'is_correct', v_existing.is_correct,
      'points', v_existing.points,
      'score', v_participant.score,
      'time_ms', v_existing.time_ms,
      'answer_option_id', v_existing.answer_option_id,
      'answer_option_ids', coalesce(v_existing.answer_option_ids, '{}'::text[]),
      'duplicate_option_ids', '{}'::text[]
    );
  end if;

  if now() >= v_sq.ends_at then
    -- Persist the close and unanswered rows, then return a structured late
    -- result. Raising here would roll all of those writes back.
    update public.session_questions
       set status = 'closed', closed_at = now()
     where id = v_sq.id and status = 'open';
    perform public.record_unanswered_answers(v_room.session_id, v_sq.id);
    return jsonb_build_object(
      'late', true,
      'closed', true,
      'session_question_id', v_sq.id,
      'participant_id', p_participant_id
    );
  end if;

  v_snapshot := v_sq.question_snapshot;

  if jsonb_typeof(p_answer) = 'array' then
    select coalesce(array_agg(value), '{}'::text[])
      into v_answer_ids
      from jsonb_array_elements_text(p_answer) as t(value);
  elsif jsonb_typeof(p_answer) = 'string' then
    v_answer_ids := array[p_answer #>> '{}'];
    v_answer_text := p_answer #>> '{}';
  elsif jsonb_typeof(p_answer) = 'object' then
    select coalesce(array_agg(value), '{}'::text[])
      into v_answer_ids
      from jsonb_array_elements_text(
        coalesce(
          p_answer -> 'option_ids',
          p_answer -> 'answer_option_ids',
          p_answer -> 'options',
          case when p_answer ? 'answer_option_id'
               then jsonb_build_array(p_answer -> 'answer_option_id')
               else '[]'::jsonb
          end,
          '[]'::jsonb
        )
      ) as t(value);
    v_answer_text := coalesce(p_answer ->> 'text', '');
  end if;

  if coalesce(v_snapshot ->> 'type', 'mcq') = 'short' then
    if jsonb_typeof(p_answer) = 'string' then
      v_answer_text := p_answer #>> '{}';
    end if;
    v_answer_text := left(v_answer_text, 120);
    if public.normalize_answer(v_answer_text) = '' then
      raise exception 'Type an answer first.' using errcode = '22023';
    end if;
    v_is_correct := exists (
      select 1
      from jsonb_array_elements_text(coalesce(v_snapshot -> 'accepted_answers', '[]'::jsonb)) accepted
      where public.normalize_answer(accepted) = public.normalize_answer(v_answer_text)
    );
  else
    select coalesce(array_agg(distinct id order by id), '{}'::text[])
      into v_selected_ids
      from unnest(v_answer_ids) as t(id)
     where id is not null
       and id <> '';
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_duplicate_ids
      from (
        select id from unnest(v_answer_ids) as t(id)
         where id is not null and id <> ''
         group by id having count(*) > 1
      ) d;
    if coalesce(array_length(v_selected_ids, 1), 0) = 0 then
      raise exception 'Choose at least one answer.' using errcode = '22023';
    end if;
    if exists (
      select 1 from unnest(v_selected_ids) id
      where not exists (
        select 1 from jsonb_array_elements(coalesce(v_snapshot -> 'options', '[]'::jsonb)) o
        where o ->> 'id' = id
      )
    ) then
      raise exception 'Choose one of the available answers.' using errcode = '22023';
    end if;

    select coalesce(array_agg(o ->> 'id' order by ord), '{}'::text[])
      into v_correct_ids
      from jsonb_array_elements(coalesce(v_snapshot -> 'options', '[]'::jsonb))
        with ordinality as t(o, ord)
     where coalesce((o ->> 'is_correct')::boolean, false);

    v_is_correct := coalesce(array_length(v_correct_ids, 1), 0) > 0
      and coalesce(array_length(v_selected_ids, 1), 0) = coalesce(array_length(v_correct_ids, 1), 0)
      and not exists (select 1 from unnest(v_selected_ids) id where not (id = any (v_correct_ids)))
      and not exists (select 1 from unnest(v_correct_ids) id where not (id = any (v_selected_ids)));

    select coalesce(string_agg(o ->> 'text', ' | ' order by ord), '')
      into v_answer_text
      from jsonb_array_elements(coalesce(v_snapshot -> 'options', '[]'::jsonb)) with ordinality as t(o, ord)
     where o ->> 'id' = any (v_selected_ids);
  end if;

  v_elapsed := greatest(0, least(
    greatest(1000, extract(epoch from (v_sq.ends_at - v_sq.started_at)) * 1000),
    extract(epoch from (now() - v_sq.started_at)) * 1000
  ));
  v_total_ms := greatest(1000, extract(epoch from (v_sq.ends_at - v_sq.started_at)) * 1000);
  v_base := least(2000, greatest(100, coalesce((v_snapshot ->> 'points')::int, 1000)));
  v_points := case
    when v_is_correct then greatest(1, round(v_base * (1 - 0.5 * (v_elapsed / v_total_ms)))::int)
    else 0
  end;
  v_time_ms := round(v_elapsed)::int;

  insert into public.answers (
    id, session_id, session_question_id, participant_id,
    answer_option_id, answer_option_ids, answer_text,
    is_correct, points, time_ms, unanswered
  )
  values (
    public.new_id('ans'), v_room.session_id, v_sq.id, p_participant_id,
    case when coalesce(array_length(v_selected_ids, 1), 0) = 1 then v_selected_ids[1] else null end,
    v_selected_ids, v_answer_text, v_is_correct, v_points, v_time_ms, false
  )
  on conflict (session_question_id, participant_id) do nothing;

  if not found then
    select * into v_existing
      from public.answers
     where session_question_id = v_sq.id and participant_id = p_participant_id;
    return jsonb_build_object(
      'duplicate', true,
      'is_correct', v_existing.is_correct,
      'points', v_existing.points,
      'score', v_participant.score,
      'time_ms', v_existing.time_ms,
      'answer_option_id', v_existing.answer_option_id,
      'answer_option_ids', coalesce(v_existing.answer_option_ids, '{}'::text[]),
      'duplicate_option_ids', v_duplicate_ids
    );
  end if;

  update public.participants
     set score = score + v_points, last_seen = now()
   where id = p_participant_id
  returning score into v_score;

  return jsonb_build_object(
    'is_correct', v_is_correct,
    'points', v_points,
    'score', v_score,
    'time_ms', v_time_ms,
    'answer_option_id', case when coalesce(array_length(v_selected_ids, 1), 0) = 1 then v_selected_ids[1] else null end,
    'answer_option_ids', v_selected_ids,
    'duplicate_option_ids', v_duplicate_ids
  );
end;
$$;

-- Do not expose a text overload: PostgREST could stringify the JSON answer
-- object and silently break multi-select scoring. All clients send JSONB.
drop function if exists public.submit_answer(text, text, text, text);

-- ── Room creation inherits quiz settings ──────────────────────

create or replace function public.create_room(p_quiz_id text, p_settings jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_quiz public.quizzes;
  v_room_id text;
  v_settings jsonb;
  v_code text;
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  select * into v_quiz from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'Quiz not found.' using errcode = 'P0002';
  end if;
  if v_quiz.status <> 'published' then
    raise exception 'Publish the quiz before hosting it.' using errcode = '55000';
  end if;
  if v_quiz.visibility <> 'public' and v_quiz.owner_id <> v_uid then
    raise exception 'This quiz is private.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.questions q where q.quiz_id = p_quiz_id) then
    raise exception 'This quiz has no questions yet.' using errcode = '55000';
  end if;

  -- Host settings win over quiz defaults, matching the local engine. The
  -- normaliser then forces auto_advance off whenever progression is manual.
  v_settings := public.normalize_room_settings(
    coalesce(v_quiz.settings, '{}'::jsonb) || coalesce(p_settings, '{}'::jsonb)
  );
  v_room_id := public.new_id('room');
  v_code := public.generate_room_code();

  insert into public.rooms (
    id, code, quiz_id, host_id, status, current_index, settings, solo
  )
  values (v_room_id, v_code, p_quiz_id, v_uid, 'lobby', -1, v_settings, false);

  if v_settings ->> 'mode' = 'team' then
    perform public.create_teams_for_room(v_room_id, (v_settings ->> 'team_count')::int);
  end if;

  perform public.log_activity(
    v_uid, 'room_created', 'Opened a room for “' || v_quiz.title || '”', v_room_id
  );

  return public.room_state_json(v_room_id, null);
end;
$$;

-- ── Sanitised state patch ─────────────────────────────────────

do $do$
begin
  if to_regprocedure('public.room_state_json_legacy(text,text)') is null
     and to_regprocedure('public.room_state_json(text,text)') is not null then
    alter function public.room_state_json(text, text) rename to room_state_json_legacy;
  end if;
end
$do$;

create or replace function public.room_state_json(
  p_room_id text,
  p_viewer_participant text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_state jsonb;
  v_room public.rooms;
  v_quiz public.quizzes;
  v_sq public.session_questions;
  v_participants jsonb;
  v_options jsonb;
  v_answer public.answers;
  v_lang text;
begin
  v_state := public.room_state_json_legacy(p_room_id, p_viewer_participant);
  select * into v_room from public.rooms where id = p_room_id;
  select * into v_quiz from public.quizzes where id = v_room.quiz_id;
  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = v_room.current_index;

  v_lang := coalesce(nullif(v_room.settings ->> 'lang', ''),
                     nullif(v_quiz.settings ->> 'lang', ''), 'en');
  v_state := jsonb_set(v_state, '{quiz,lang}', to_jsonb(v_lang), true);

  if v_sq.id is not null then
    select coalesce(jsonb_agg(
             item || jsonb_build_object(
               'answered', exists (
                 select 1 from public.answers a
                 where a.session_question_id = v_sq.id
                   and a.participant_id = item ->> 'id'
                   and not a.unanswered
               )
             )
           ), '[]'::jsonb)
      into v_participants
      from jsonb_array_elements(coalesce(v_state -> 'participants', '[]'::jsonb)) item;
    v_state := jsonb_set(v_state, '{participants}', v_participants, true);

    if v_state -> 'my_participant' is not null then
      v_state := jsonb_set(
        v_state,
        '{my_participant,answered}',
        to_jsonb(exists (
          select 1 from public.answers a
          where a.session_question_id = v_sq.id
            and a.participant_id = p_viewer_participant
            and not a.unanswered
        )),
        true
      );
    end if;

    select coalesce(jsonb_agg(
             option || jsonb_build_object(
               'answer_count', (
                 select count(*) from public.answers a
                 where a.session_question_id = v_sq.id
                   and not a.unanswered
                   and (a.answer_option_ids @> array[option ->> 'id']
                        or a.answer_option_id = option ->> 'id')
               )
             )
           ), '[]'::jsonb)
      into v_options
      from jsonb_array_elements(coalesce(v_state -> 'question' -> 'options', '[]'::jsonb)) option;
    v_state := jsonb_set(v_state, '{question,options}', coalesce(v_options, '[]'::jsonb), true);

    v_state := jsonb_set(
      v_state,
      '{question,answers_count}',
      to_jsonb((select count(*) from public.answers a
                 where a.session_question_id = v_sq.id and not a.unanswered)),
      true
    );
    v_state := jsonb_set(
      v_state,
      '{answered_count}',
      to_jsonb((select count(*) from public.answers a
                 where a.session_question_id = v_sq.id and not a.unanswered)),
      true
    );

    if p_viewer_participant is not null
       and v_state -> 'question' -> 'my_answer' is not null then
      select * into v_answer
        from public.answers
       where session_question_id = v_sq.id and participant_id = p_viewer_participant;
      if found then
        v_state := jsonb_set(
          v_state,
          '{question,my_answer,answer_option_ids}',
          to_jsonb(coalesce(v_answer.answer_option_ids, '{}'::text[])),
          true
        );
        v_state := jsonb_set(
          v_state,
          '{question,my_answer,unanswered}',
          to_jsonb(v_answer.unanswered),
          true
        );
      end if;
    end if;
  end if;

  return v_state;
end;
$$;

-- Public room reads must prove that the viewer owns the participant session.
-- Internal SECURITY DEFINER callers keep using room_state_json directly.
revoke all on function public.get_room_state(text, text) from public, anon, authenticated;
drop function if exists public.get_room_state(text, text);

create or replace function public.get_room_state(
  p_room_id text,
  p_participant_id text default null,
  p_viewer_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_uid uuid := auth.uid();
  v_safe_participant text := null;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;

  perform public.tick_room(p_room_id);

  if p_participant_id is not null then
    if v_room.host_id = v_uid then
      v_safe_participant := p_participant_id;
    elsif exists (
      select 1 from public.participants p
       where p.id = p_participant_id
         and p.room_id = p_room_id
         and (
           (p_viewer_token is not null and p.token = p_viewer_token)
           or (v_uid is not null and p.user_id = v_uid)
         )
    ) then
      v_safe_participant := p_participant_id;
    end if;
  end if;

  return public.room_state_json(p_room_id, v_safe_participant);
end;
$$;

do $do$
begin
  if to_regprocedure('public.get_session_results_legacy(text,text)') is null
     and to_regprocedure('public.get_session_results(text,text)') is not null then
    alter function public.get_session_results(text, text) rename to get_session_results_legacy;
  end if;
end
$do$;

-- Drop the old two-argument RPC before creating the hardened three-argument
-- version so PostgREST never keeps a stale, unauthenticated entry point.
revoke all on function public.get_session_results(text, text) from public, anon, authenticated;
drop function if exists public.get_session_results(text, text);

create or replace function public.get_session_results(
  p_session_id text,
  p_participant_id text default null,
  p_viewer_token text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_state jsonb;
  v_stats jsonb;
  v_answers_count int;
  v_avg_time int;
  v_uid uuid := auth.uid();
  v_safe_participant text := null;
begin
  -- Only the owning account (or a caller with the participant token) may
  -- receive the personalised answer view.
  if p_participant_id is not null then
    if v_uid is not null and exists (
      select 1 from public.participants p
       where p.id = p_participant_id and p.user_id = v_uid
    ) then
      v_safe_participant := p_participant_id;
    elsif p_viewer_token is not null and exists (
      select 1 from public.participants p
       where p.id = p_participant_id and p.token = p_viewer_token
    ) then
      v_safe_participant := p_participant_id;
    end if;
  end if;

  v_state := public.get_session_results_legacy(p_session_id, v_safe_participant);

  -- Recompute question stats for this session only. The legacy function
  -- grouped by question id across sessions, which could drop or misattach rows.
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'index', sq."index",
             'prompt', coalesce(sq.question_snapshot ->> 'prompt', 'Question'),
             'type', coalesce(sq.question_snapshot ->> 'type', 'mcq'),
             'points', coalesce((sq.question_snapshot ->> 'points')::int, 0),
             'correct_option', coalesce((
               select string_agg(o ->> 'text', ' / ' order by ord)
                 from jsonb_array_elements(coalesce(sq.question_snapshot -> 'options', '[]'::jsonb))
                   with ordinality as t(o, ord)
                where coalesce((o ->> 'is_correct')::boolean, false)
             ), ''),
             'accepted_answers', coalesce(sq.question_snapshot -> 'accepted_answers', '[]'::jsonb),
             'answers', count(a.id) filter (where not coalesce(a.unanswered, false)),
             'correct', count(a.id) filter (
               where not coalesce(a.unanswered, false) and a.is_correct
             ),
             'accuracy', case
               when count(a.id) filter (where not coalesce(a.unanswered, false)) = 0 then 0
               else round(
                 100.0 * count(a.id) filter (
                   where not coalesce(a.unanswered, false) and a.is_correct
                 )
                 / count(a.id) filter (where not coalesce(a.unanswered, false))
               )::int end,
             'avg_time_ms', case
               when count(a.id) filter (where not coalesce(a.unanswered, false)) = 0 then 0
               else round(avg(a.time_ms) filter (
                 where not coalesce(a.unanswered, false)
               ))::int end
           )
           order by sq."index"
         ), '[]'::jsonb)
    into v_stats
    from public.session_questions sq
    left join public.answers a on a.session_question_id = sq.id
   where sq.session_id = p_session_id;

  v_state := jsonb_set(v_state, '{question_stats}', coalesce(v_stats, '[]'::jsonb), true);

  select count(*) into v_answers_count
    from public.answers where session_id = p_session_id and not unanswered;
  select coalesce(round(avg(time_ms)), 0)::int into v_avg_time
    from public.answers where session_id = p_session_id and not unanswered;

  v_state := jsonb_set(v_state, '{totals,answers}', to_jsonb(v_answers_count), true);
  v_state := jsonb_set(v_state, '{totals,avg_time_ms}', to_jsonb(v_avg_time), true);
  return v_state;
end;
$$;

-- ── Starter template ──────────────────────────────────────────

insert into public.templates (id, title, description, category, icon, questions)
values (
  'tpl_aids_ar',
  'تحدي التوعية بمرض SIDA',
  'سبعة أسئلة عربية بالإجابات الصحيحة المتعددة. راجع المفاتيح المقترحة قبل بدء الغرفة مباشرة.',
  'Science',
  'shield',
  '[
    {"type":"mcq","prompt":"طرق انتقال فيروس SIDA (الجواب الصحيح)","time_limit":20,"points":1000,"options":["عن طريق الاتصال الجنسي غير المحمي مع الشريك غير المصاب.","عن طريق المصافحة.","الاحتكاك مع الإفرازات الجنسية أو الدم خلال العلاقة الجنسية.","عن طريق التشارك في الحقن خلال تعاطي المخدرات."],"correct":[0,2,3],"explanation":"مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة."},
    {"type":"mcq","prompt":"انتقال فيروس SIDA من الأم إلى الجنين (الجواب الصحيح)","time_limit":20,"points":1000,"options":["خلال آخر فترة الحمل.","خلال الولادة.","عند الرضاعة."],"correct":[0,1,2],"explanation":"مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة."},
    {"type":"mcq","prompt":"لا يمكن انتقال فيروس SIDA عن طريق (الجواب الخطأ)","time_limit":20,"points":1000,"options":["التقبيل والعناق.","البعوض.","عبر برك السباحة واستعمال الحمامات ودورات المياه.","الدم الملوث."],"correct":[3],"explanation":"مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة."},
    {"type":"mcq","prompt":"الحالة الوبائية بتونس (الجواب الصحيح)","time_limit":20,"points":1000,"options":["يفوق 1%.","1/10.","أقل من 0.1%."],"correct":[2],"explanation":"مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة."},
    {"type":"mcq","prompt":"هل يوجد في تونس مراكز للكشف والتحليل عن فيروس SIDA؟ (الجواب الصحيح)","time_limit":20,"points":1000,"options":["موجودة ومجانية.","موجودة بمقابل.","غير موجودة في بعض الجهات."],"correct":[0],"explanation":"مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة."},
    {"type":"mcq","prompt":"هل التحليل عن SIDA (الجواب الصحيح)","time_limit":20,"points":1000,"options":["تطوعي.","يتطلب إعطاء هوية."],"correct":[0],"explanation":"مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة."},
    {"type":"mcq","prompt":"الوقاية من انتقال SIDA عن طريق (الجواب الصحيح)","time_limit":20,"points":1000,"options":["تعدد العلاقات الجنسية غير المحمية.","استعمال الواقي الذكري خلال العلاقة الجنسية.","استعمال الحقن ذات الاستعمال الوحيد.","الاكتفاء بشريك واحد وفيّ."],"correct":[1,2,3],"explanation":"مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة."}
  ]'::jsonb
)
on conflict (id) do update set
  title = excluded.title,
  description = excluded.description,
  category = excluded.category,
  icon = excluded.icon,
  questions = excluded.questions;

-- ── Grants ─────────────────────────────────────────────────────

-- Public RPC surface: only these named functions are callable by browsers.
revoke all on function public.submit_answer(text, text, text, jsonb) from public;
revoke all on function public.get_room_state(text, text, text) from public;
revoke all on function public.get_session_results(text, text, text) from public;
revoke all on function public.create_quiz_from_template(text) from public;

-- Internal helpers are never publicly executable. SECURITY DEFINER callers
-- still work because they run as the function owner.
revoke all on function public.room_state_json(text, text) from public, anon, authenticated;
revoke all on function public.room_state_json_legacy(text, text) from public, anon, authenticated;
revoke all on function public.get_session_results_legacy(text, text) from public, anon, authenticated;
revoke all on function public.record_unanswered_answers(text, text) from public, anon, authenticated;
revoke all on function public.tick_room(text) from public, anon, authenticated;

grant execute on function public.submit_answer(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.get_room_state(text, text, text) to anon, authenticated;
grant execute on function public.get_session_results(text, text, text) to anon, authenticated;
grant execute on function public.create_quiz_from_template(text) to authenticated;
grant execute on function public.create_room(text, jsonb) to authenticated;
grant execute on function public.close_question_early(text) to authenticated;
grant execute on function public.advance_question(text) to authenticated;
grant execute on function public.tick_room(text) to service_role;
grant execute on function public.record_unanswered_answers(text, text) to service_role;
grant execute on function public.room_state_json_legacy(text, text) to service_role;
grant execute on function public.get_session_results_legacy(text, text) to service_role;
