-- ═══════════════════════════════════════════════════════════════
-- MD LABS QUIZ — live game engine
--
-- Every rule that decides scores, timers, permissions or what a
-- participant is allowed to see runs here, inside Postgres. The
-- browser only ever receives sanitised question payloads.
-- ═══════════════════════════════════════════════════════════════

-- ── Small helpers ──────────────────────────────────────────────
create or replace function public.normalize_answer(p_value text)
returns text
language sql
immutable
as $$
  select btrim(regexp_replace(lower(coalesce(p_value, '')), '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function public.normalize_room_settings(p_settings jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'mode', case when p_settings ->> 'mode' = 'team' then 'team' else 'individual' end,
    'team_count', least(4, greatest(2, coalesce((p_settings ->> 'team_count')::int, 2))),
    'auto_advance', coalesce((p_settings ->> 'auto_advance')::boolean, true),
    'show_leaderboard', coalesce((p_settings ->> 'show_leaderboard')::boolean, true),
    'allow_late_join', coalesce((p_settings ->> 'allow_late_join')::boolean, true),
    'reveal_seconds', least(15, greatest(3, coalesce((p_settings ->> 'reveal_seconds')::int, 6)))
  );
$$;

create or replace function public.generate_room_code()
returns text
language plpgsql
volatile
as $$
declare
  v_alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text;
  v_i int;
  v_try int := 0;
begin
  loop
    v_try := v_try + 1;
    v_code := '';
    for v_i in 1 .. 6 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    exit when not exists (
      select 1 from public.rooms where code = v_code and status <> 'ended'
    );
    exit when v_try >= 40;
  end loop;
  return v_code;
end;
$$;

create or replace function public.team_palette(p_index int)
returns jsonb
language sql
immutable
as $$
  select case p_index
    when 0 then jsonb_build_object('name', 'Blue Bolts', 'color', '#2563EB')
    when 1 then jsonb_build_object('name', 'Teal Titans', 'color', '#14B8A6')
    when 2 then jsonb_build_object('name', 'Orange Orbit', 'color', '#F97316')
    else jsonb_build_object('name', 'Purple Pulse', 'color', '#7C3AED')
  end;
$$;

create or replace function public.create_teams_for_room(p_room_id text, p_count int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_i int;
  v_count int := least(4, greatest(2, coalesce(p_count, 2)));
begin
  for v_i in 0 .. v_count - 1 loop
    insert into public.teams (id, room_id, name, color)
    values (
      public.new_id('team'), p_room_id,
      public.team_palette(v_i) ->> 'name',
      public.team_palette(v_i) ->> 'color'
    );
  end loop;
end;
$$;

create or replace function public.create_session_questions(p_session_id text, p_quiz_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.session_questions (
    id, session_id, question_id, "index", status, question_snapshot
  )
  select
    public.new_id('sq'),
    p_session_id,
    q.id,
    (row_number() over (order by q.position, q.created_at) - 1)::int,
    'pending',
    jsonb_build_object(
      'id', q.id,
      'type', q.type,
      'prompt', q.prompt,
      'image_url', q.image_url,
      'time_limit', q.time_limit,
      'points', q.points,
      'options', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', o ->> 'id',
            'text', o ->> 'text',
            'is_correct', (o ->> 'id') = any (q.correct_option_ids)
          ) order by ord
        )
        from jsonb_array_elements(q.options) with ordinality as t(o, ord)
      ), '[]'::jsonb),
      'accepted_answers', to_jsonb(q.accepted_answers),
      'explanation', q.explanation
    )
  from public.questions q
  where q.quiz_id = p_quiz_id;
end;
$$;

create or replace function public.open_session_question(p_room_id text, p_index int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_sq public.session_questions;
  v_limit int;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found or v_room.session_id is null then return false; end if;

  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = p_index;
  if not found then return false; end if;

  v_limit := least(120, greatest(5, coalesce((v_sq.question_snapshot ->> 'time_limit')::int, 20)));

  update public.session_questions
     set status = 'open',
         started_at = now(),
         ends_at = now() + (v_limit || ' seconds')::interval,
         closed_at = null
   where id = v_sq.id;

  update public.rooms
     set current_index = p_index,
         status = 'active'
   where id = p_room_id;

  return true;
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
   where session_id = v_session.id
     and "index" = v_room.current_index
     and status = 'open';

  update public.sessions
     set status = 'ended', ended_at = now(), end_reason = p_reason
   where id = v_session.id;

  update public.rooms
     set status = 'ended', ended_at = now()
   where id = p_room_id;

  select count(*) into v_total
    from public.session_questions where session_id = v_session.id;

  delete from public.results where session_id = v_session.id;

  insert into public.results (
    id, session_id, participant_id, name, avatar_url, team_id, score,
    correct_count, answered_count, total_questions, accuracy, avg_time_ms, rank
  )
  select
    public.new_id('res'),
    v_session.id,
    x.id,
    x.name,
    x.avatar_url,
    x.team_id,
    x.score,
    x.correct_count,
    x.answered_count,
    v_total,
    case when v_total = 0 then 0 else round(100.0 * x.correct_count / v_total)::int end,
    x.avg_time_ms,
    rank() over (order by x.score desc, x.name asc)
  from (
    select
      p.id, p.name, p.avatar_url, p.team_id, p.score,
      count(a.id) filter (where a.is_correct)::int as correct_count,
      count(a.id)::int as answered_count,
      case when count(a.id) = 0 then 0 else round(avg(a.time_ms))::int end as avg_time_ms
    from public.participants p
    left join public.answers a
      on a.participant_id = p.id and a.session_id = v_session.id
    where p.session_id = v_session.id
    group by p.id, p.name, p.avatar_url, p.team_id, p.score
  ) x;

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

  if v_sq.status = 'open' and v_sq.ends_at is not null
     and now() >= v_sq.ends_at + interval '900 milliseconds' then
    update public.session_questions
       set status = 'closed', closed_at = now()
     where id = v_sq.id;
    return true;
  end if;

  if v_sq.status = 'closed'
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

-- ── Room state (sanitised) ─────────────────────────────────────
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
  v_room public.rooms;
  v_quiz public.quizzes;
  v_creator jsonb;
  v_session public.sessions;
  v_sq public.session_questions;
  v_total int;
  v_revealed boolean := false;
  v_question jsonb := null;
  v_my_answer jsonb := null;
  v_my jsonb := null;
  v_participants jsonb;
  v_teams jsonb;
  v_leaderboard jsonb;
  v_team_board jsonb;
  v_phase text := 'lobby';
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;

  select * into v_quiz from public.quizzes where id = v_room.quiz_id;
  if found then
    select jsonb_build_object(
      'id', pr.id, 'display_name', pr.display_name,
      'avatar_url', pr.avatar_url, 'bio', pr.bio
    ) into v_creator
    from public.profiles pr where pr.id = v_quiz.owner_id;
  end if;

  if v_room.session_id is not null then
    select * into v_session from public.sessions where id = v_room.session_id;
  end if;

  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = v_room.current_index;

  if v_sq.id is not null then
    v_revealed := v_sq.status = 'closed';
  end if;

  select count(*) into v_total
    from public.session_questions
   where session_id = v_room.session_id;

  if v_total = 0 and v_quiz.id is not null then
    select question_count into v_total from public.quizzes where id = v_quiz.id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id,
      'name', x.name,
      'avatar_url', x.avatar_url,
      'user_id', x.user_id,
      'score', x.score,
      'team_id', x.team_id,
      'team_name', x.team_name,
      'ready', x.ready,
      'is_host', x.is_host,
      'online', x.online,
      'joined_at', x.joined_at,
      'answered', x.answered,
      'rank', x.rank
    ) order by x.rank), '[]'::jsonb)
  into v_participants
  from (
    select
      p.id, p.name, p.avatar_url, p.user_id, p.score, p.team_id,
      tm.name as team_name, p.ready, p.is_host, p.joined_at,
      (p.connected and p.last_seen > now() - interval '60 seconds') as online,
      case when v_sq.id is null then false else exists (
        select 1 from public.answers a
        where a.session_question_id = v_sq.id and a.participant_id = p.id
      ) end as answered,
      rank() over (order by p.score desc, p.name asc) as rank
    from public.participants p
    left join public.teams tm on tm.id = p.team_id
    where p.room_id = p_room_id
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', tm.id,
      'name', tm.name,
      'color', tm.color,
      'members', (select count(*) from public.participants p where p.team_id = tm.id),
      'score', coalesce((select sum(p.score) from public.participants p where p.team_id = tm.id), 0)
    ) order by tm.created_at), '[]'::jsonb)
  into v_teams
  from public.teams tm
  where tm.room_id = p_room_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'name', x.name, 'avatar_url', x.avatar_url,
      'score', x.score, 'team_id', x.team_id, 'team_name', x.team_name,
      'is_viewer', x.id = p_viewer_participant, 'rank', x.rank
    ) order by x.rank), '[]'::jsonb)
  into v_leaderboard
  from (
    select p.id, p.name, p.avatar_url, p.score, p.team_id, tm.name as team_name,
      rank() over (order by p.score desc, p.name asc) as rank
    from public.participants p
    left join public.teams tm on tm.id = p.team_id
    where p.room_id = p_room_id
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'name', x.name, 'color', x.color,
      'score', x.score, 'members', x.members, 'rank', x.rank
    ) order by x.rank), '[]'::jsonb)
  into v_team_board
  from (
    select tm.id, tm.name, tm.color,
      coalesce((select sum(p.score) from public.participants p where p.team_id = tm.id), 0) as score,
      (select count(*) from public.participants p where p.team_id = tm.id) as members,
      rank() over (order by coalesce((
        select sum(p.score) from public.participants p where p.team_id = tm.id
      ), 0) desc, tm.name asc) as rank
    from public.teams tm
    where tm.room_id = p_room_id
  ) x;

  if v_sq.id is not null then
    select jsonb_build_object(
      'id', v_sq.id,
      'question_id', v_sq.question_id,
      'index', v_sq."index",
      'total', v_total,
      'type', coalesce(v_sq.question_snapshot ->> 'type', 'mcq'),
      'prompt', coalesce(v_sq.question_snapshot ->> 'prompt', ''),
      'image_url', coalesce(v_sq.question_snapshot ->> 'image_url', ''),
      'time_limit', coalesce((v_sq.question_snapshot ->> 'time_limit')::int, 20),
      'points', coalesce((v_sq.question_snapshot ->> 'points')::int, 1000),
      'options', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', o ->> 'id',
            'text', o ->> 'text',
            'answer_count', (
              select count(*) from public.answers a
              where a.session_question_id = v_sq.id and a.answer_option_id = o ->> 'id'
            )
          ) || case
                 when v_revealed then jsonb_build_object(
                   'is_correct', coalesce((o ->> 'is_correct')::boolean, false)
                 )
                 else '{}'::jsonb
               end
          order by ord
        )
        from jsonb_array_elements(
          coalesce(v_sq.question_snapshot -> 'options', '[]'::jsonb)
        ) with ordinality as t(o, ord)
      ), '[]'::jsonb),
      'started_at', v_sq.started_at,
      'ends_at', v_sq.ends_at,
      'status', v_sq.status,
      'server_time', now(),
      'remaining_ms', case
        when v_revealed or v_sq.ends_at is null then 0
        else greatest(0, floor(extract(epoch from (v_sq.ends_at - now())) * 1000)::int)
      end,
      'answers_count', (select count(*) from public.answers a where a.session_question_id = v_sq.id),
      'participants_count', (select count(*) from public.participants p where p.room_id = p_room_id),
      'revealed', v_revealed,
      'reveal', case when v_revealed then jsonb_build_object(
        'correct_option_ids', coalesce((
          select jsonb_agg(o ->> 'id')
          from jsonb_array_elements(coalesce(v_sq.question_snapshot -> 'options', '[]'::jsonb)) o
          where coalesce((o ->> 'is_correct')::boolean, false)
        ), '[]'::jsonb),
        'correct_option_text', coalesce((
          select string_agg(o ->> 'text', ' / ')
          from jsonb_array_elements(coalesce(v_sq.question_snapshot -> 'options', '[]'::jsonb)) o
          where coalesce((o ->> 'is_correct')::boolean, false)
        ), ''),
        'accepted_answers', coalesce(v_sq.question_snapshot -> 'accepted_answers', '[]'::jsonb),
        'explanation', coalesce(v_sq.question_snapshot ->> 'explanation', '')
      ) else null end
    )
    into v_question;

    if p_viewer_participant is not null then
      select jsonb_build_object(
          'answer_option_id', a.answer_option_id,
          'answer_text', a.answer_text,
          'time_ms', a.time_ms
        ) || case
               when v_revealed then jsonb_build_object(
                 'is_correct', a.is_correct, 'points', a.points
               )
               else '{}'::jsonb
             end
      into v_my_answer
      from public.answers a
      where a.session_question_id = v_sq.id and a.participant_id = p_viewer_participant;
    end if;
  end if;

  if p_viewer_participant is not null then
    select jsonb_build_object(
      'id', p.id,
      'name', p.name,
      'avatar_url', p.avatar_url,
      'user_id', p.user_id,
      'score', p.score,
      'team_id', p.team_id,
      'team_name', tm.name,
      'ready', p.ready,
      'is_host', p.is_host,
      'online', (p.connected and p.last_seen > now() - interval '60 seconds'),
      'joined_at', p.joined_at,
      'answered', case when v_sq.id is null then false else exists (
        select 1 from public.answers a
        where a.session_question_id = v_sq.id and a.participant_id = p.id
      ) end
    )
    into v_my
    from public.participants p
    left join public.teams tm on tm.id = p.team_id
    where p.id = p_viewer_participant and p.room_id = p_room_id;
  end if;

  if v_room.status = 'ended' then
    v_phase := 'ended';
  elsif v_room.status = 'paused' then
    v_phase := 'paused';
  elsif v_room.status = 'active' then
    v_phase := case when v_sq.status = 'closed' then 'reveal' else 'question' end;
  end if;

  return jsonb_build_object(
    'room', jsonb_build_object(
      'id', v_room.id,
      'code', v_room.code,
      'host_id', v_room.host_id,
      'status', v_room.status,
      'settings', v_room.settings,
      'created_at', v_room.created_at,
      'started_at', v_room.started_at,
      'ended_at', v_room.ended_at,
      'current_index', v_room.current_index,
      'solo', v_room.solo,
      'quiz_id', v_room.quiz_id
    ),
    'quiz', case when v_quiz.id is not null then jsonb_build_object(
      'id', v_quiz.id,
      'title', v_quiz.title,
      'category', v_quiz.category,
      'cover_image', v_quiz.cover_image,
      'creator', coalesce(v_creator, '{}'::jsonb),
      'question_count', v_total,
      'question_time_total', coalesce((
        select sum(q.time_limit) from public.questions q where q.quiz_id = v_quiz.id
      ), 0)
    ) else jsonb_build_object(
      'id', v_room.quiz_id,
      'title', coalesce(v_session.quiz_snapshot ->> 'title', 'Quiz'),
      'category', coalesce(v_session.quiz_snapshot ->> 'category', ''),
      'cover_image', coalesce(v_session.quiz_snapshot ->> 'cover_image', ''),
      'creator', null,
      'question_count', v_total,
      'question_time_total', 0
    ) end,
    'session', case when v_session.id is not null then jsonb_build_object(
      'id', v_session.id,
      'status', v_session.status,
      'started_at', v_session.started_at,
      'ended_at', v_session.ended_at,
      'mode', v_session.mode,
      'question_count', v_total
    ) else null end,
    'phase', v_phase,
    'participants', coalesce(v_participants, '[]'::jsonb),
    'teams', coalesce(v_teams, '[]'::jsonb),
    'question', v_question,
    'answered_count', case when v_sq.id is null then 0 else (
      select count(*) from public.answers a where a.session_question_id = v_sq.id
    ) end,
    'leaderboard', coalesce(v_leaderboard, '[]'::jsonb),
    'team_leaderboard', coalesce(v_team_board, '[]'::jsonb),
    'my_participant', v_my,
    'is_host', (v_room.host_id is not null and v_room.host_id = auth.uid()),
    'server_time', now(),
    'total_questions', v_total,
    'results_url', case when v_session.id is not null
      then 'results.html?session=' || v_session.id else null end
  );
end;
$$;

-- ── Room reads ─────────────────────────────────────────────────
create or replace function public.get_room_state(
  p_room_id text,
  p_participant_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.tick_room(p_room_id);
  return public.room_state_json(p_room_id, p_participant_id);
end;
$$;

create or replace function public.get_room_by_code(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_quiz public.quizzes;
begin
  select * into v_room
    from public.rooms
   where code = upper(btrim(coalesce(p_code, '')));
  if not found then return null; end if;
  select * into v_quiz from public.quizzes where id = v_room.quiz_id;
  return jsonb_build_object(
    'id', v_room.id,
    'code', v_room.code,
    'status', v_room.status,
    'quiz_title', coalesce(v_quiz.title, 'Quiz'),
    'host_id', v_room.host_id,
    'participant_count', (
      select count(*) from public.participants p where p.room_id = v_room.id
    ),
    'created_at', v_room.created_at
  );
end;
$$;

-- ── Room lifecycle ─────────────────────────────────────────────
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

  v_room_id := public.new_id('room');
  v_settings := public.normalize_room_settings(coalesce(p_settings, '{}'::jsonb));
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

create or replace function public.update_room_settings(p_room_id text, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_settings jsonb;
  v_team_count int;
  v_keep text[];
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from v_uid then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status <> 'lobby' then
    raise exception 'Settings can only change in the lobby.' using errcode = '55000';
  end if;

  v_settings := public.normalize_room_settings(v_room.settings || coalesce(p_settings, '{}'::jsonb));
  v_team_count := (v_settings ->> 'team_count')::int;

  update public.rooms set settings = v_settings where id = p_room_id;

  if v_settings ->> 'mode' = 'individual' then
    update public.participants set team_id = null where room_id = p_room_id;
    delete from public.teams where room_id = p_room_id;
  elsif v_settings ->> 'mode' = 'team' then
    if not exists (select 1 from public.teams where room_id = p_room_id) then
      perform public.create_teams_for_room(p_room_id, v_team_count);
    else
      select array_agg(id order by created_at)
        into v_keep
        from (
          select id, created_at from public.teams
          where room_id = p_room_id
          order by created_at
          limit v_team_count
        ) t;

      update public.participants
         set team_id = v_keep[1]
       where room_id = p_room_id and team_id is not null
         and not (team_id = any (v_keep));

      delete from public.teams
       where room_id = p_room_id and not (id = any (v_keep));
    end if;
  end if;

  return public.room_state_json(p_room_id, null);
end;
$$;

create or replace function public.join_room(
  p_code text,
  p_room_id text,
  p_display_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_profile public.profiles;
  v_existing public.participants;
  v_name text;
  v_display_name text := '';
  v_avatar_url text := '';
  v_participant_id text;
  v_token text;
  v_team_id text;
begin
  if p_room_id is not null then
    select * into v_room from public.rooms where id = p_room_id;
  else
    select * into v_room
      from public.rooms
     where code = upper(btrim(coalesce(p_code, '')));
  end if;

  if not found then
    raise exception 'That room code does not match a live room.' using errcode = 'P0002';
  end if;
  if v_room.status = 'ended' then
    raise exception 'This game has already ended.' using errcode = '55000';
  end if;
  if v_uid is not null and v_room.host_id = v_uid then
    raise exception 'You are hosting this room — open the host screen to run the game.' using errcode = '55000';
  end if;

  if v_uid is not null then
    select * into v_profile from public.profiles where id = v_uid;
    if found then
      v_display_name := coalesce(v_profile.display_name, '');
      v_avatar_url := coalesce(v_profile.avatar_url, '');
    end if;
    select * into v_existing
      from public.participants
     where room_id = v_room.id and user_id = v_uid;
    if found then
      update public.participants
         set connected = true, last_seen = now()
       where id = v_existing.id;
      return jsonb_build_object(
        'participantId', v_existing.id,
        'token', v_existing.token,
        'roomId', v_room.id,
        'roomCode', v_room.code,
        'name', v_existing.name,
        'rejoin', true
      );
    end if;
  end if;

  if v_room.status = 'active'
     and not coalesce((v_room.settings ->> 'allow_late_join')::boolean, true) then
    raise exception 'This game is already in progress and late joining is disabled.' using errcode = '55000';
  end if;

  v_name := btrim(coalesce(nullif(p_display_name, ''), nullif(v_display_name, ''), ''));
  if char_length(v_name) < 2 or char_length(v_name) > 24 then
    raise exception 'Enter a display name between 2 and 24 characters.' using errcode = '22023';
  end if;

  if v_room.settings ->> 'mode' = 'team' then
    select tm.id into v_team_id
      from public.teams tm
     where tm.room_id = v_room.id
     order by (select count(*) from public.participants p where p.team_id = tm.id), tm.created_at
     limit 1;
  end if;

  v_participant_id := public.new_id('p');
  v_token := public.new_id('tok');

  insert into public.participants (
    id, room_id, user_id, name, avatar_url, token, score, team_id,
    ready, connected, is_host
  )
  values (
    v_participant_id, v_room.id, v_uid, v_name,
    v_avatar_url, v_token, 0, v_team_id,
    v_room.status = 'active', true, false
  );

  perform public.log_activity(
    v_uid, 'room_joined', 'Joined “' || v_room.code || '”', v_room.id
  );

  return jsonb_build_object(
    'participantId', v_participant_id,
    'token', v_token,
    'roomId', v_room.id,
    'roomCode', v_room.code,
    'name', v_name,
    'rejoin', false
  );
end;
$$;

create or replace function public.rejoin_room(
  p_room_id text,
  p_participant_id text,
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_participant public.participants;
begin
  select * into v_participant
    from public.participants
   where id = p_participant_id and room_id = p_room_id;
  if not found then
    raise exception 'You are not in this room.' using errcode = 'P0002';
  end if;
  if v_participant.token <> p_token then
    raise exception 'Participant session is invalid. Please rejoin.' using errcode = '42501';
  end if;
  update public.participants
     set connected = true, last_seen = now()
   where id = p_participant_id;
  return jsonb_build_object(
    'participantId', p_participant_id,
    'token', p_token,
    'roomId', p_room_id
  );
end;
$$;

create or replace function public.heartbeat(
  p_room_id text,
  p_participant_id text,
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.participants
     set last_seen = now(), connected = true
   where id = p_participant_id and room_id = p_room_id;
  return jsonb_build_object('ok', found);
end;
$$;

create or replace function public.leave_room(
  p_room_id text,
  p_participant_id text,
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_participant public.participants;
begin
  select * into v_participant
    from public.participants
   where id = p_participant_id and room_id = p_room_id;
  if not found then
    raise exception 'You are not in this room.' using errcode = 'P0002';
  end if;
  if v_participant.token <> p_token then
    raise exception 'Participant session is invalid. Please rejoin.' using errcode = '42501';
  end if;
  update public.participants
     set connected = false, ready = false
   where id = p_participant_id;
  return jsonb_build_object('left', true);
end;
$$;

create or replace function public.set_ready(
  p_room_id text,
  p_participant_id text,
  p_token text,
  p_ready boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_participant public.participants;
begin
  select * into v_participant
    from public.participants
   where id = p_participant_id and room_id = p_room_id;
  if not found then
    raise exception 'You are not in this room.' using errcode = 'P0002';
  end if;
  if v_participant.token <> p_token then
    raise exception 'Participant session is invalid. Please rejoin.' using errcode = '42501';
  end if;
  update public.participants
     set ready = coalesce(p_ready, false), last_seen = now()
   where id = p_participant_id;
  return jsonb_build_object('ready', coalesce(p_ready, false));
end;
$$;

create or replace function public.choose_team(
  p_room_id text,
  p_participant_id text,
  p_token text,
  p_team_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_participant public.participants;
  v_room public.rooms;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.status <> 'lobby' then
    raise exception 'Teams are locked once the game starts.' using errcode = '55000';
  end if;
  select * into v_participant
    from public.participants
   where id = p_participant_id and room_id = p_room_id;
  if not found then
    raise exception 'You are not in this room.' using errcode = 'P0002';
  end if;
  if v_participant.token <> p_token then
    raise exception 'Participant session is invalid. Please rejoin.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.teams where id = p_team_id and room_id = p_room_id) then
    raise exception 'That team is not part of this room.' using errcode = 'P0002';
  end if;
  update public.participants set team_id = p_team_id where id = p_participant_id;
  return jsonb_build_object('teamId', p_team_id);
end;
$$;

create or replace function public.assign_participant_team(
  p_room_id text,
  p_participant_id text,
  p_team_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from auth.uid() then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status <> 'lobby' then
    raise exception 'Teams are locked once the game starts.' using errcode = '55000';
  end if;
  if p_team_id is not null
     and not exists (select 1 from public.teams where id = p_team_id and room_id = p_room_id) then
    raise exception 'Unknown team.' using errcode = 'P0002';
  end if;
  update public.participants
     set team_id = p_team_id
   where id = p_participant_id and room_id = p_room_id;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.create_team(
  p_room_id text,
  p_name text,
  p_color text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_name text := btrim(coalesce(p_name, ''));
  v_id text;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from auth.uid() then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status <> 'lobby' then
    raise exception 'Teams are locked once the game starts.' using errcode = '55000';
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 24 then
    raise exception 'Team name must be 2–24 characters.' using errcode = '22023';
  end if;
  if (select count(*) from public.teams where room_id = p_room_id) >= 6 then
    raise exception 'Maximum of 6 teams.' using errcode = '22023';
  end if;
  v_id := public.new_id('team');
  insert into public.teams (id, room_id, name, color)
  values (
    v_id, p_room_id, v_name,
    case when coalesce(p_color, '') ~* '^#[0-9a-f]{6}$' then p_color else '#2563EB' end
  );
  return jsonb_build_object('teamId', v_id);
end;
$$;

create or replace function public.remove_participant(p_room_id text, p_participant_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from auth.uid() then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status = 'ended' then
    raise exception 'This game has ended.' using errcode = '55000';
  end if;
  delete from public.answers where participant_id = p_participant_id;
  delete from public.participants
   where id = p_participant_id and room_id = p_room_id;
  return jsonb_build_object('removed', true);
end;
$$;

create or replace function public.start_game(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_quiz public.quizzes;
  v_session_id text;
  v_player_count int;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from v_uid then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status <> 'lobby' then
    raise exception 'This room has already started.' using errcode = '55000';
  end if;

  select count(*) into v_player_count
    from public.participants where room_id = p_room_id;
  if v_player_count = 0 then
    raise exception 'At least one player needs to join before you start.' using errcode = '55000';
  end if;

  select * into v_quiz from public.quizzes where id = v_room.quiz_id;
  if not found then
    raise exception 'Quiz not found.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.questions q where q.quiz_id = v_quiz.id) then
    raise exception 'This quiz has no questions.' using errcode = '55000';
  end if;

  v_session_id := public.new_id('ses');

  insert into public.sessions (
    id, room_id, quiz_id, host_id, mode, status, quiz_snapshot
  )
  values (
    v_session_id, p_room_id, v_quiz.id, v_uid,
    case when v_room.settings ->> 'mode' = 'team' then 'team' else 'individual' end,
    'active',
    jsonb_build_object(
      'title', v_quiz.title,
      'category', v_quiz.category,
      'cover_image', v_quiz.cover_image,
      'question_count', (select count(*) from public.questions q where q.quiz_id = v_quiz.id)
    )
  );

  update public.participants
     set session_id = v_session_id, score = 0, ready = true
   where room_id = p_room_id;

  perform public.create_session_questions(v_session_id, v_quiz.id);

  update public.rooms
     set session_id = v_session_id,
         status = 'active',
         started_at = now(),
         current_index = 0
   where id = p_room_id;

  perform public.open_session_question(p_room_id, 0);

  perform public.log_activity(
    v_uid, 'session_started', 'Started “' || v_quiz.title || '”', v_session_id
  );

  return public.room_state_json(p_room_id, null);
end;
$$;

create or replace function public.pause_game(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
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
  update public.rooms set status = 'paused', paused_at = now() where id = p_room_id;
  return public.room_state_json(p_room_id, null);
end;
$$;

create or replace function public.resume_game(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_paused_for interval;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from auth.uid() then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status <> 'paused' then
    raise exception 'The game is not paused.' using errcode = '55000';
  end if;

  v_paused_for := coalesce(now() - v_room.paused_at, interval '0 seconds');

  update public.session_questions
     set ends_at = ends_at + v_paused_for
   where session_id = v_room.session_id
     and "index" = v_room.current_index
     and status = 'open'
     and ends_at is not null;

  update public.rooms
     set status = 'active', paused_at = null
   where id = p_room_id;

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
  v_paused_for interval;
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
    v_paused_for := coalesce(now() - v_room.paused_at, interval '0 seconds');
    update public.session_questions
       set ends_at = ends_at + v_paused_for
     where session_id = v_room.session_id
       and "index" = v_room.current_index
       and status = 'open'
       and ends_at is not null;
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

create or replace function public.close_question_early(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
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
  update public.session_questions
     set status = 'closed', closed_at = now()
   where session_id = v_room.session_id
     and "index" = v_room.current_index
     and status = 'open';
  return public.room_state_json(p_room_id, null);
end;
$$;

create or replace function public.end_game(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if v_room.host_id is distinct from auth.uid() then
    raise exception 'Only the room host can do that.' using errcode = '42501';
  end if;
  if v_room.status <> 'ended' then
    perform public.finalize_session(p_room_id, 'host');
  end if;
  return public.room_state_json(p_room_id, null);
end;
$$;

-- ── Answering ──────────────────────────────────────────────────
create or replace function public.submit_answer(
  p_room_id text,
  p_participant_id text,
  p_token text,
  p_answer text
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
  v_option jsonb;
  v_answer_text text := '';
  v_answer_option text := null;
  v_is_correct boolean := false;
  v_base int;
  v_started_ms numeric;
  v_total_ms numeric;
  v_elapsed numeric;
  v_points int := 0;
  v_time_ms int := 0;
  v_score int;
  v_new_id text;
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
  if v_participant.token <> p_token then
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
  if now() > v_sq.ends_at + interval '900 milliseconds' then
    update public.session_questions
       set status = 'closed', closed_at = now()
     where id = v_sq.id;
    raise exception 'Time is up for this question.' using errcode = '55000';
  end if;

  select * into v_existing
    from public.answers
   where session_question_id = v_sq.id and participant_id = p_participant_id;
  if found then
    return jsonb_build_object(
      'duplicate', true,
      'is_correct', v_existing.is_correct,
      'points', v_existing.points,
      'score', v_participant.score,
      'time_ms', v_existing.time_ms
    );
  end if;

  v_snapshot := v_sq.question_snapshot;

  if v_snapshot ->> 'type' = 'short' then
    v_answer_text := left(coalesce(p_answer, ''), 120);
    v_is_correct := public.normalize_answer(v_answer_text) <> ''
      and exists (
        select 1
        from jsonb_array_elements_text(
          coalesce(v_snapshot -> 'accepted_answers', '[]'::jsonb)
        ) accepted
        where public.normalize_answer(accepted) = public.normalize_answer(v_answer_text)
      );
  else
    v_answer_option := p_answer;
    select o into v_option
      from jsonb_array_elements(coalesce(v_snapshot -> 'options', '[]'::jsonb)) o
     where o ->> 'id' = v_answer_option;
    if v_option is null then
      raise exception 'Choose one of the available answers.' using errcode = '22023';
    end if;
    v_is_correct := coalesce((v_option ->> 'is_correct')::boolean, false);
    v_answer_text := coalesce(v_option ->> 'text', '');
  end if;

  v_started_ms := extract(epoch from (now() - v_sq.started_at)) * 1000;
  v_total_ms := greatest(1000, extract(epoch from (v_sq.ends_at - v_sq.started_at)) * 1000);
  v_elapsed := greatest(0, least(v_total_ms, v_started_ms));
  v_base := least(2000, greatest(100, coalesce((v_snapshot ->> 'points')::int, 1000)));
  v_points := case
    when v_is_correct then greatest(1, round(v_base * (1 - 0.5 * (v_elapsed / v_total_ms)))::int)
    else 0
  end;
  v_time_ms := round(v_elapsed)::int;

  v_new_id := public.new_id('ans');

  insert into public.answers (
    id, session_id, session_question_id, participant_id,
    answer_option_id, answer_text, is_correct, points, time_ms
  )
  values (
    v_new_id, v_room.session_id, v_sq.id, p_participant_id,
    v_answer_option, v_answer_text, v_is_correct, v_points, v_time_ms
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
      'time_ms', v_existing.time_ms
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
    'answer_option_id', v_answer_option
  );
end;
$$;

-- ── Solo practice ──────────────────────────────────────────────
create or replace function public.start_solo(p_quiz_id text, p_display_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_quiz public.quizzes;
  v_room_id text;
  v_participant_id text;
  v_token text;
  v_session_id text;
  v_name text;
  v_profile_name text := '';
  v_avatar_url text := '';
begin
  select * into v_quiz from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'This quiz is not available for practice.' using errcode = 'P0002';
  end if;
  if v_quiz.status <> 'published'
     and v_quiz.owner_id is distinct from v_uid then
    raise exception 'This quiz is not available for practice.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.questions q where q.quiz_id = p_quiz_id) then
    raise exception 'This quiz has no questions yet.' using errcode = '55000';
  end if;

  if v_uid is not null then
    select * into v_profile from public.profiles where id = v_uid;
    if found then
      v_profile_name := coalesce(v_profile.display_name, '');
      v_avatar_url := coalesce(v_profile.avatar_url, '');
    end if;
  end if;

  v_name := left(
    coalesce(nullif(btrim(p_display_name), ''), nullif(v_profile_name, ''), 'Solo player'),
    24
  );

  v_room_id := public.new_id('solo');
  v_participant_id := public.new_id('p');
  v_token := public.new_id('tok');
  v_session_id := public.new_id('ses');

  insert into public.rooms (
    id, code, quiz_id, host_id, status, current_index, session_id, settings, solo
  )
  values (
    v_room_id,
    'S' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5)),
    p_quiz_id,
    v_uid,
    'active',
    0,
    v_session_id,
    public.normalize_room_settings(
      jsonb_build_object('mode', 'individual', 'auto_advance', false, 'show_leaderboard', true)
    ),
    true
  );

  insert into public.participants (
    id, room_id, session_id, user_id, name, avatar_url, token,
    score, ready, connected, is_host
  )
  values (
    v_participant_id, v_room_id, v_session_id, v_uid, v_name,
    v_avatar_url, v_token, 0, true, true, false
  );

  insert into public.sessions (
    id, room_id, quiz_id, host_id, mode, status, quiz_snapshot
  )
  values (
    v_session_id, v_room_id, p_quiz_id, v_uid, 'solo', 'active',
    jsonb_build_object(
      'title', v_quiz.title,
      'category', v_quiz.category,
      'cover_image', v_quiz.cover_image,
      'question_count', (select count(*) from public.questions q where q.quiz_id = p_quiz_id)
    )
  );

  perform public.create_session_questions(v_session_id, p_quiz_id);
  perform public.open_session_question(v_room_id, 0);

  perform public.log_activity(
    v_uid, 'practice_started', 'Practised “' || v_quiz.title || '”', v_session_id
  );

  return jsonb_build_object(
    'roomId', v_room_id,
    'participantId', v_participant_id,
    'token', v_token,
    'sessionId', v_session_id,
    'name', v_name
  );
end;
$$;

create or replace function public.solo_advance(
  p_room_id text,
  p_participant_id text,
  p_token text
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
  v_next public.session_questions;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;
  if not v_room.solo then
    raise exception 'Not a solo room.' using errcode = '42501';
  end if;

  select * into v_participant
    from public.participants
   where id = p_participant_id and room_id = p_room_id;
  if not found then
    raise exception 'You are not in this room.' using errcode = 'P0002';
  end if;
  if v_participant.token <> p_token then
    raise exception 'Participant session is invalid. Please rejoin.' using errcode = '42501';
  end if;

  select * into v_sq
    from public.session_questions
   where session_id = v_room.session_id and "index" = v_room.current_index;
  if not found then
    return public.room_state_json(p_room_id, p_participant_id);
  end if;

  if v_sq.status = 'open' then
    update public.session_questions
       set status = 'closed', closed_at = now()
     where id = v_sq.id;
  else
    select * into v_next
      from public.session_questions
     where session_id = v_room.session_id and "index" = v_sq."index" + 1;
    if found then
      perform public.open_session_question(p_room_id, v_next."index");
    else
      perform public.finalize_session(p_room_id, 'solo');
    end if;
  end if;

  return public.room_state_json(p_room_id, p_participant_id);
end;
$$;

-- ── Results ────────────────────────────────────────────────────
create or replace function public.get_session_results(
  p_session_id text,
  p_participant_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_session public.sessions;
  v_quiz public.quizzes;
  v_room public.rooms;
  v_leaderboard jsonb;
  v_team_board jsonb;
  v_question_stats jsonb;
  v_viewer jsonb := null;
  v_answers_count int;
  v_avg_score int;
  v_avg_accuracy int;
  v_avg_time int;
  v_player_count int;
  v_question_count int;
begin
  select * into v_session from public.sessions where id = p_session_id;
  if not found then
    raise exception 'Results not found.' using errcode = 'P0002';
  end if;

  select * into v_quiz from public.quizzes where id = v_session.quiz_id;
  if v_session.room_id is not null then
    select * into v_room from public.rooms where id = v_session.room_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'participant_id', r.participant_id,
      'name', r.name,
      'avatar_url', r.avatar_url,
      'team_id', r.team_id,
      'score', r.score,
      'correct_count', r.correct_count,
      'answered_count', r.answered_count,
      'total_questions', r.total_questions,
      'accuracy', r.accuracy,
      'avg_time_ms', r.avg_time_ms,
      'team_rank', r.team_rank,
      'rank', r.rank
    ) order by r.rank, r.name), '[]'::jsonb)
  into v_leaderboard
  from public.results r
  where r.session_id = p_session_id;

  if v_leaderboard = '[]'::jsonb and v_session.status = 'ended' then
    -- Defensive recompute when results were never materialised.
    select count(*) into v_question_count
      from public.session_questions where session_id = p_session_id;
    select coalesce(jsonb_agg(jsonb_build_object(
        'participant_id', x.id,
        'name', x.name,
        'avatar_url', x.avatar_url,
        'team_id', x.team_id,
        'score', x.score,
        'correct_count', x.correct_count,
        'answered_count', x.answered_count,
        'total_questions', v_question_count,
        'accuracy', case when v_question_count = 0 then 0
          else round(100.0 * x.correct_count / v_question_count)::int end,
        'avg_time_ms', x.avg_time_ms,
        'team_rank', null,
        'rank', x.rank
      ) order by x.rank), '[]'::jsonb)
    into v_leaderboard
    from (
      select p.id, p.name, p.avatar_url, p.team_id, p.score,
        count(a.id) filter (where a.is_correct)::int as correct_count,
        count(a.id)::int as answered_count,
        case when count(a.id) = 0 then 0 else round(avg(a.time_ms))::int end as avg_time_ms,
        rank() over (order by p.score desc, p.name asc) as rank
      from public.participants p
      left join public.answers a
        on a.participant_id = p.id and a.session_id = p_session_id
      where p.session_id = p_session_id
      group by p.id, p.name, p.avatar_url, p.team_id, p.score
    ) x;
  end if;

  if jsonb_array_length(coalesce(v_session.team_results, '[]'::jsonb)) > 0 then
    v_team_board := v_session.team_results;
  elsif v_session.room_id is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
        'team_id', x.team_id,
        'name', x.name,
        'color', x.color,
        'score', x.score,
        'members', x.members,
        'rank', x.rank
      ) order by x.rank), '[]'::jsonb)
    into v_team_board
    from (
      select
        tm.id as team_id, tm.name, tm.color,
        coalesce(sum((r ->> 'score')::int), 0) as score,
        count(r) as members,
        rank() over (order by coalesce(sum((r ->> 'score')::int), 0) desc, tm.name asc) as rank
      from public.teams tm
      left join jsonb_array_elements(coalesce(v_leaderboard, '[]'::jsonb)) r
        on (r ->> 'team_id') = tm.id
      where tm.room_id = v_session.room_id
      group by tm.id, tm.name, tm.color
    ) x;
  else
    v_team_board := '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'index', sq."index",
      'prompt', coalesce(sq.question_snapshot ->> 'prompt', 'Question'),
      'type', coalesce(sq.question_snapshot ->> 'type', 'mcq'),
      'points', coalesce((sq.question_snapshot ->> 'points')::int, 0),
      'correct_option', coalesce((
        select string_agg(o ->> 'text', ' / ')
        from jsonb_array_elements(coalesce(sq.question_snapshot -> 'options', '[]'::jsonb)) o
        where coalesce((o ->> 'is_correct')::boolean, false)
      ), ''),
      'accepted_answers', coalesce(sq.question_snapshot -> 'accepted_answers', '[]'::jsonb),
      'answers', (select count(*) from public.answers a where a.session_question_id = sq.id),
      'correct', (
        select count(*) from public.answers a
        where a.session_question_id = sq.id and a.is_correct
      ),
      'accuracy', (
        select case when count(*) = 0 then 0
          else round(100.0 * count(*) filter (where a.is_correct) / count(*))::int end
        from public.answers a where a.session_question_id = sq.id
      ),
      'avg_time_ms', (
        select case when count(*) = 0 then 0 else round(avg(a.time_ms))::int end
        from public.answers a where a.session_question_id = sq.id
      )
    ) order by sq."index"), '[]'::jsonb)
  into v_question_stats
  from public.session_questions sq
  where sq.session_id = p_session_id;

  if p_participant_id is not null then
    select r into v_viewer
      from jsonb_array_elements(coalesce(v_leaderboard, '[]'::jsonb)) r
     where r ->> 'participant_id' = p_participant_id;
  end if;
  if v_viewer is null and v_uid is not null then
    select r into v_viewer
      from jsonb_array_elements(coalesce(v_leaderboard, '[]'::jsonb)) r
     where r ->> 'participant_id' in (
       select p.id from public.participants p
       where p.session_id = p_session_id and p.user_id = v_uid
     )
     limit 1;
  end if;

  select count(*) into v_player_count
    from jsonb_array_elements(coalesce(v_leaderboard, '[]'::jsonb));
  select count(*) into v_answers_count
    from public.answers where session_id = p_session_id;
  select coalesce(round(avg((r ->> 'score')::int)), 0)::int into v_avg_score
    from jsonb_array_elements(coalesce(v_leaderboard, '[]'::jsonb)) r;
  select coalesce(round(avg((r ->> 'accuracy')::int)), 0)::int into v_avg_accuracy
    from jsonb_array_elements(coalesce(v_leaderboard, '[]'::jsonb)) r;
  select coalesce(round(avg(time_ms)), 0)::int into v_avg_time
    from public.answers where session_id = p_session_id;

  return jsonb_build_object(
    'session', jsonb_build_object(
      'id', v_session.id,
      'status', v_session.status,
      'started_at', v_session.started_at,
      'ended_at', v_session.ended_at,
      'mode', v_session.mode,
      'host_id', v_session.host_id,
      'duration_ms', case
        when v_session.ended_at is not null and v_session.started_at is not null
          then floor(extract(epoch from (v_session.ended_at - v_session.started_at)) * 1000)::bigint
        else 0
      end,
      'quiz_snapshot', v_session.quiz_snapshot
    ),
    'quiz', case when v_quiz.id is not null then jsonb_build_object(
      'id', v_quiz.id,
      'title', v_quiz.title,
      'category', v_quiz.category,
      'cover_image', v_quiz.cover_image,
      'visibility', v_quiz.visibility,
      'status', v_quiz.status
    ) else jsonb_build_object(
      'id', v_session.quiz_id,
      'title', coalesce(v_session.quiz_snapshot ->> 'title', 'Quiz'),
      'category', coalesce(v_session.quiz_snapshot ->> 'category', ''),
      'cover_image', coalesce(v_session.quiz_snapshot ->> 'cover_image', ''),
      'visibility', 'private',
      'status', 'draft'
    ) end,
    'room', case when v_room.id is not null
      then jsonb_build_object('id', v_room.id, 'code', v_room.code)
      else null end,
    'leaderboard', coalesce(v_leaderboard, '[]'::jsonb),
    'team_leaderboard', coalesce(v_team_board, '[]'::jsonb),
    'question_stats', coalesce(v_question_stats, '[]'::jsonb),
    'viewer', v_viewer,
    'is_host', (v_session.host_id is not null and v_session.host_id = v_uid),
    'totals', jsonb_build_object(
      'players', v_player_count,
      'questions', jsonb_array_length(coalesce(v_question_stats, '[]'::jsonb)),
      'answers', v_answers_count,
      'avg_score', coalesce(v_avg_score, 0),
      'avg_accuracy', coalesce(v_avg_accuracy, 0),
      'avg_time_ms', coalesce(v_avg_time, 0)
    )
  );
end;
$$;

-- ── Housekeeping ───────────────────────────────────────────────
-- Called by the `maintain-rooms` Edge Function (service role) on a schedule.
create or replace function public.maintain_rooms(p_max_age_minutes int default 180)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms;
  v_count int := 0;
begin
  for v_room in
    select *
      from public.rooms
     where status in ('lobby', 'active', 'paused')
       and coalesce(started_at, created_at)
           < now() - (least(10080, greatest(10, coalesce(p_max_age_minutes, 180))) || ' minutes')::interval
  loop
    if v_room.session_id is not null then
      perform public.finalize_session(v_room.id, 'abandoned');
    else
      update public.rooms
         set status = 'ended', ended_at = now()
       where id = v_room.id;
    end if;
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('closed', v_count);
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────
revoke all on function public.create_room(text, jsonb) from public;
revoke all on function public.update_room_settings(text, jsonb) from public;
revoke all on function public.assign_participant_team(text, text, text) from public;
revoke all on function public.create_team(text, text, text) from public;
revoke all on function public.remove_participant(text, text) from public;
revoke all on function public.start_game(text) from public;
revoke all on function public.pause_game(text) from public;
revoke all on function public.resume_game(text) from public;
revoke all on function public.advance_question(text) from public;
revoke all on function public.close_question_early(text) from public;
revoke all on function public.end_game(text) from public;
revoke all on function public.finalize_session(text, text) from public;
revoke all on function public.tick_room(text) from public;
revoke all on function public.open_session_question(text, int) from public;
revoke all on function public.create_session_questions(text, text) from public;
revoke all on function public.create_teams_for_room(text, int) from public;
revoke all on function public.generate_room_code() from public;
revoke all on function public.maintain_rooms(integer) from public;

grant execute on function public.get_room_state(text, text) to anon, authenticated;
grant execute on function public.get_room_by_code(text) to anon, authenticated;
grant execute on function public.join_room(text, text, text) to anon, authenticated;
grant execute on function public.rejoin_room(text, text, text) to anon, authenticated;
grant execute on function public.heartbeat(text, text, text) to anon, authenticated;
grant execute on function public.leave_room(text, text, text) to anon, authenticated;
grant execute on function public.set_ready(text, text, text, boolean) to anon, authenticated;
grant execute on function public.choose_team(text, text, text, text) to anon, authenticated;
grant execute on function public.submit_answer(text, text, text, text) to anon, authenticated;
grant execute on function public.start_solo(text, text) to anon, authenticated;
grant execute on function public.solo_advance(text, text, text) to anon, authenticated;
grant execute on function public.get_session_results(text, text) to anon, authenticated;
grant execute on function public.create_room(text, jsonb) to authenticated;
grant execute on function public.update_room_settings(text, jsonb) to authenticated;
grant execute on function public.assign_participant_team(text, text, text) to authenticated;
grant execute on function public.create_team(text, text, text) to authenticated;
grant execute on function public.remove_participant(text, text) to authenticated;
grant execute on function public.start_game(text) to authenticated;
grant execute on function public.pause_game(text) to authenticated;
grant execute on function public.resume_game(text) to authenticated;
grant execute on function public.advance_question(text) to authenticated;
grant execute on function public.close_question_early(text) to authenticated;
grant execute on function public.end_game(text) to authenticated;
grant execute on function public.maintain_rooms(integer) to service_role;
