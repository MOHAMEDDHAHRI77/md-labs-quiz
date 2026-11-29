-- ═══════════════════════════════════════════════════════════════
-- MD LABS QUIZ — public API functions
-- All reads that need aggregation or answer sanitisation live here.
-- ═══════════════════════════════════════════════════════════════

create or replace function public.log_activity(
  p_user_id uuid,
  p_type text,
  p_message text,
  p_entity_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user_id is null then return; end if;
  insert into public.activity (id, user_id, type, message, entity_id)
  values (public.new_id('act'), p_user_id, p_type, left(p_message, 240), p_entity_id);
  -- keep the feed bounded
  delete from public.activity
   where user_id = p_user_id
     and id not in (
       select id from public.activity where user_id = p_user_id
       order by created_at desc limit 400
     );
end;
$$;

create or replace function public.profile_json(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', p.id,
    'email', p.email,
    'display_name', p.display_name,
    'bio', p.bio,
    'avatar_url', p.avatar_url,
    'role', p.role,
    'theme_preference', p.theme_preference,
    'email_verified', p.email_verified,
    'created_at', p.created_at,
    'is_demo', p.is_demo
  )
  from public.profiles p
  where p.id = p_user_id;
$$;

-- ── Quiz JSON helpers ──────────────────────────────────────────
create or replace function public.question_json(p_question public.questions, p_include_answers boolean)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', q.id,
    'quiz_id', q.quiz_id,
    'type', q.type,
    'prompt', q.prompt,
    'image_url', q.image_url,
    'time_limit', q.time_limit,
    'points', q.points,
    'position', q.position,
    'options', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', o ->> 'id', 'text', o ->> 'text')
        || case
             when p_include_answers
               then jsonb_build_object('is_correct', (o ->> 'id') = any (q.correct_option_ids))
             else '{}'::jsonb
           end
        order by ord
      )
      from jsonb_array_elements(q.options) with ordinality as t(o, ord)
    ), '[]'::jsonb),
    'accepted_answers',
      case when p_include_answers then to_jsonb(q.accepted_answers) else '[]'::jsonb end,
    'explanation', case when p_include_answers then q.explanation else '' end
  )
  from public.questions q
  where q.id = p_question.id;
$$;

create or replace function public.quiz_summary_json(p_quiz public.quizzes)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', q.id,
    'owner_id', q.owner_id,
    'title', q.title,
    'description', q.description,
    'category', q.category,
    'cover_image', q.cover_image,
    'visibility', q.visibility,
    'status', q.status,
    'settings', q.settings,
    'created_at', q.created_at,
    'updated_at', q.updated_at,
    'published_at', q.published_at,
    'question_count', q.question_count,
    'total_points', q.total_points,
    'estimated_minutes', greatest(1, ceil(coalesce((
      select sum(x.time_limit) from public.questions x where x.quiz_id = q.id
    ), 0) / 60.0)::int),
    'plays', (select count(*) from public.sessions s where s.quiz_id = q.id),
    'players', (
      select count(distinct p.id)
      from public.participants p
      join public.sessions s on s.id = p.session_id
      where s.quiz_id = q.id
    ),
    'creator', (
      select jsonb_build_object(
        'id', pr.id,
        'display_name', pr.display_name,
        'avatar_url', pr.avatar_url,
        'bio', pr.bio
      )
      from public.profiles pr where pr.id = q.owner_id
    )
  )
  from public.quizzes q
  where q.id = p_quiz.id;
$$;

create or replace function public.quiz_full_json(p_quiz_id text, p_include_answers boolean)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.quiz_summary_json(q) || jsonb_build_object(
    'questions', coalesce((
      select jsonb_agg(public.question_json(qu, p_include_answers) order by qu.position)
      from public.questions qu
      where qu.quiz_id = q.id
    ), '[]'::jsonb)
  )
  from public.quizzes q
  where q.id = p_quiz_id;
$$;

-- ── Quiz reads ─────────────────────────────────────────────────
create or replace function public.get_quiz(p_quiz_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_quiz public.quizzes;
begin
  select * into v_quiz from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'Quiz not found.' using errcode = 'P0002';
  end if;
  if v_uid is distinct from v_quiz.owner_id
     and (v_quiz.visibility <> 'public' or v_quiz.status <> 'published') then
    raise exception 'This quiz is private or not published yet.' using errcode = 'P0002';
  end if;
  return public.quiz_full_json(p_quiz_id, v_uid = v_quiz.owner_id);
end;
$$;

create or replace function public.list_public_quizzes(
  p_search text default '',
  p_category text default 'all',
  p_sort text default 'popular',
  p_limit integer default 12,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_items jsonb;
  v_categories jsonb;
  v_search text := btrim(coalesce(p_search, ''));
begin
  select count(*) into v_total
  from public.quizzes q
  where q.status = 'published'
    and q.visibility = 'public'
    and (v_search = ''
      or q.title ilike '%' || v_search || '%'
      or q.description ilike '%' || v_search || '%'
      or q.category ilike '%' || v_search || '%'
      or exists (
        select 1 from public.profiles p
        where p.id = q.owner_id and p.display_name ilike '%' || v_search || '%'
      ))
    and (coalesce(p_category, 'all') = 'all' or q.category = p_category);

  select coalesce(jsonb_agg(public.quiz_summary_json(x) order by
      case when p_sort = 'latest' then extract(epoch from coalesce(x.published_at, x.created_at)) end desc,
      case when p_sort = 'az' then x.title end asc,
      case when p_sort = 'questions' then x.question_count end desc,
      case when p_sort = 'popular' then (select count(*) from public.sessions s where s.quiz_id = x.id) end desc,
      coalesce(x.published_at, x.created_at) desc
    ), '[]'::jsonb)
  into v_items
  from (
    select q.*
    from public.quizzes q
    where q.status = 'published'
      and q.visibility = 'public'
      and (v_search = ''
        or q.title ilike '%' || v_search || '%'
        or q.description ilike '%' || v_search || '%'
        or q.category ilike '%' || v_search || '%'
        or exists (
          select 1 from public.profiles p
          where p.id = q.owner_id and p.display_name ilike '%' || v_search || '%'
        ))
      and (coalesce(p_category, 'all') = 'all' or q.category = p_category)
    order by
      case when p_sort = 'latest' then extract(epoch from coalesce(q.published_at, q.created_at)) end desc,
      case when p_sort = 'az' then q.title end asc,
      case when p_sort = 'questions' then q.question_count end desc,
      case when p_sort = 'popular' then (select count(*) from public.sessions s where s.quiz_id = q.id) end desc,
      coalesce(q.published_at, q.created_at) desc
    limit greatest(0, least(100, coalesce(p_limit, 12)))
    offset greatest(0, coalesce(p_offset, 0))
  ) x;

  select jsonb_agg(jsonb_build_object(
    'name', c.name,
    'count', (
      select count(*) from public.quizzes q
      where q.status = 'published' and q.visibility = 'public' and q.category = c.name
    )
  ) order by c.ord)
  into v_categories
  from (
    select name, ord from jsonb_to_recordset(
      '[
        {"name":"Geography","ord":1},{"name":"Science","ord":2},
        {"name":"Technology","ord":3},{"name":"Sports","ord":4},
        {"name":"Entertainment","ord":5},{"name":"Mathematics","ord":6},
        {"name":"Art & Design","ord":7},{"name":"Languages","ord":8}
      ]'::jsonb
    ) as t(name text, ord int)
  ) c;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'hasMore', (coalesce(p_offset, 0) + coalesce(p_limit, 12)) < v_total,
    'categories', coalesce(v_categories, '[]'::jsonb)
  );
end;
$$;

create or replace function public.list_my_quizzes()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(public.quiz_summary_json(q) order by q.updated_at desc), '[]'::jsonb)
  from public.quizzes q
  where q.owner_id = auth.uid();
$$;

-- ── Quiz writes ────────────────────────────────────────────────
create or replace function public.save_quiz(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_id text := nullif(btrim(coalesce(p_payload ->> 'id', '')), '');
  v_quiz public.quizzes;
  v_title text := btrim(coalesce(p_payload ->> 'title', ''));
  v_status text := case when p_payload ->> 'status' = 'published' then 'published' else 'draft' end;
  v_questions jsonb := coalesce(p_payload -> 'questions', '[]'::jsonb);
  v_q jsonb;
  v_qid text;
  v_opts jsonb;
  v_correct text[];
  v_i integer;
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  if char_length(v_title) < 3 then
    raise exception 'Quiz title must be at least 3 characters.';
  end if;
  if char_length(v_title) > 120 then
    raise exception 'Quiz title must be 120 characters or fewer.';
  end if;
  if v_status = 'published' and jsonb_array_length(v_questions) = 0 then
    raise exception 'Add at least one question before publishing.';
  end if;

  if v_id is not null then
    select * into v_quiz from public.quizzes where id = v_id;
    if not found then
      raise exception 'Quiz not found.' using errcode = 'P0002';
    end if;
    if v_quiz.owner_id <> v_uid then
      raise exception 'You do not have permission to edit this quiz.' using errcode = '42501';
    end if;
  else
    v_id := public.new_id('quiz');
  end if;

  insert into public.quizzes (
    id, owner_id, title, description, category, cover_image,
    visibility, status, settings, published_at
  )
  values (
    v_id, v_uid, v_title, left(coalesce(p_payload ->> 'description', ''), 600),
    coalesce(nullif(btrim(p_payload ->> 'category'), ''), 'General'),
    coalesce(p_payload ->> 'cover_image', ''),
    case when p_payload ->> 'visibility' = 'private' then 'private' else 'public' end,
    v_status,
    coalesce(p_payload -> 'settings', '{}'::jsonb),
    case when v_status = 'published' then now() else null end
  )
  on conflict (id) do update set
    title = excluded.title,
    description = excluded.description,
    category = excluded.category,
    cover_image = excluded.cover_image,
    visibility = excluded.visibility,
    status = excluded.status,
    settings = excluded.settings,
    published_at = case
      when excluded.status = 'published' then coalesce(public.quizzes.published_at, now())
      else public.quizzes.published_at
    end
  where public.quizzes.owner_id = v_uid;

  delete from public.questions where quiz_id = v_id;

  for v_i in 0 .. jsonb_array_length(v_questions) - 1 loop
    v_q := v_questions -> v_i;
    v_qid := coalesce(nullif(btrim(v_q ->> 'id'), ''), public.new_id('q'));

    select
      coalesce(jsonb_agg(
        jsonb_build_object(
          'id', coalesce(nullif(o ->> 'id', ''), v_qid || '_o' || ord),
          'text', coalesce(o ->> 'text', '')
        ) order by ord
      ), '[]'::jsonb),
      coalesce(array_agg(coalesce(nullif(o ->> 'id', ''), v_qid || '_o' || ord))
        filter (where coalesce((o ->> 'is_correct')::boolean, false)), '{}'::text[])
    into v_opts, v_correct
    from jsonb_array_elements(coalesce(v_q -> 'options', '[]'::jsonb)) with ordinality as t(o, ord);

    insert into public.questions (
      id, quiz_id, type, prompt, image_url, time_limit, points, position,
      options, correct_option_ids, accepted_answers, explanation
    )
    values (
      v_qid, v_id,
      case when v_q ->> 'type' in ('mcq', 'truefalse', 'short', 'image')
           then v_q ->> 'type' else 'mcq' end,
      left(coalesce(nullif(btrim(v_q ->> 'prompt'), ''), 'Untitled question'), 300),
      coalesce(v_q ->> 'image_url', ''),
      least(120, greatest(5, coalesce((v_q ->> 'time_limit')::int, 20))),
      least(2000, greatest(100, coalesce((v_q ->> 'points')::int, 1000))),
      v_i,
      v_opts,
      v_correct,
      coalesce(array(
        select jsonb_array_elements_text(coalesce(v_q -> 'accepted_answers', '[]'::jsonb))
      ), '{}'::text[]),
      left(coalesce(v_q ->> 'explanation', ''), 500)
    );
  end loop;

  update public.quizzes q
     set question_count = (select count(*) from public.questions x where x.quiz_id = v_id),
         total_points = coalesce((select sum(x.points) from public.questions x where x.quiz_id = v_id), 0)
   where q.id = v_id;

  perform public.log_activity(
    v_uid,
    case when v_status = 'published' then 'quiz_published' else 'quiz_updated' end,
    (case when v_status = 'published' then 'Published ' else 'Saved draft ' end) || '“' || v_title || '”',
    v_id
  );

  return public.quiz_full_json(v_id, true);
end;
$$;

create or replace function public.delete_quiz(p_quiz_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_title text;
  v_live integer;
begin
  select owner_id, title into v_owner, v_title from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'Quiz not found.' using errcode = 'P0002';
  end if;
  if v_owner <> v_uid then
    raise exception 'You do not have permission to edit this quiz.' using errcode = '42501';
  end if;
  select count(*) into v_live
    from public.rooms
   where quiz_id = p_quiz_id and status in ('lobby', 'active', 'paused');
  if v_live > 0 then
    raise exception 'This quiz has a live room. End the room before deleting the quiz.' using errcode = '55000';
  end if;
  delete from public.quizzes where id = p_quiz_id;
  perform public.log_activity(v_uid, 'quiz_deleted', 'Deleted “' || coalesce(v_title, 'a quiz') || '”');
  return jsonb_build_object('deleted', true);
end;
$$;

create or replace function public.set_quiz_status(p_quiz_id text, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_quiz public.quizzes;
begin
  select * into v_quiz from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'Quiz not found.' using errcode = 'P0002';
  end if;
  if v_quiz.owner_id <> v_uid then
    raise exception 'You do not have permission to edit this quiz.' using errcode = '42501';
  end if;
  if p_status not in ('draft', 'published') then
    raise exception 'Unknown quiz status.';
  end if;
  if p_status = 'published' and v_quiz.question_count = 0 then
    raise exception 'Add at least one question before publishing.';
  end if;
  update public.quizzes
     set status = p_status,
         published_at = case when p_status = 'published' then coalesce(published_at, now()) else published_at end
   where id = p_quiz_id;
  perform public.log_activity(
    v_uid,
    case when p_status = 'published' then 'quiz_published' else 'quiz_unpublished' end,
    (case when p_status = 'published' then 'Published “' else 'Moved to draft “' end) || v_quiz.title || '”',
    p_quiz_id
  );
  return jsonb_build_object('status', p_status);
end;
$$;

create or replace function public.duplicate_quiz(p_quiz_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_src public.quizzes;
  v_new text;
  v_q public.questions;
  v_new_qid text;
begin
  select * into v_src from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'Quiz not found.' using errcode = 'P0002';
  end if;
  if v_src.owner_id <> v_uid
     and not (v_src.visibility = 'public' and v_src.status = 'published') then
    raise exception 'You cannot duplicate this quiz.' using errcode = '42501';
  end if;
  v_new := public.new_id('quiz');
  insert into public.quizzes (
    id, owner_id, title, description, category, cover_image, visibility, status, settings
  )
  values (
    v_new, v_uid, left(v_src.title || ' (copy)', 120), v_src.description,
    v_src.category, v_src.cover_image, 'private', 'draft', v_src.settings
  );

  for v_q in select * from public.questions where quiz_id = p_quiz_id order by position loop
    v_new_qid := public.new_id('q');
    insert into public.questions (
      id, quiz_id, type, prompt, image_url, time_limit, points, position,
      options, correct_option_ids, accepted_answers, explanation
    )
    values (
      v_new_qid, v_new, v_q.type, v_q.prompt, v_q.image_url, v_q.time_limit,
      v_q.points, v_q.position,
      coalesce((
        select jsonb_agg(jsonb_build_object('id', v_new_qid || '_o' || ord, 'text', o ->> 'text') order by ord)
        from jsonb_array_elements(v_q.options) with ordinality as t(o, ord)
      ), '[]'::jsonb),
      (select coalesce(array_agg(v_new_qid || '_o' || ord), '{}'::text[])
         from jsonb_array_elements(v_q.options) with ordinality as t(o, ord)
        where (o ->> 'id') = any (v_q.correct_option_ids)),
      v_q.accepted_answers,
      v_q.explanation
    );
  end loop;

  update public.quizzes q
     set question_count = (select count(*) from public.questions x where x.quiz_id = v_new),
         total_points = coalesce((select sum(x.points) from public.questions x where x.quiz_id = v_new), 0)
   where q.id = v_new;

  perform public.log_activity(v_uid, 'quiz_created', 'Duplicated “' || v_src.title || '”', v_new);
  return jsonb_build_object('id', v_new);
end;
$$;

-- ── Public stats / profile / dashboard ─────────────────────────
create or replace function public.public_stats()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'quizzes', (select count(*) from public.quizzes where status = 'published' and visibility = 'public'),
    'questions', (select coalesce(sum(question_count), 0) from public.quizzes where status = 'published' and visibility = 'public'),
    'players', (select count(*) from public.profiles),
    'games', (select count(*) from public.sessions),
    'answers', (select count(*) from public.answers),
    'categories', (select count(distinct category) from public.quizzes where status = 'published' and visibility = 'public')
  );
$$;

create or replace function public.get_profile(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
begin
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    raise exception 'Profile not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'id', v_profile.id,
    'email', case when v_uid = v_profile.id then v_profile.email else '' end,
    'display_name', v_profile.display_name,
    'bio', v_profile.bio,
    'avatar_url', v_profile.avatar_url,
    'role', v_profile.role,
    'theme_preference', v_profile.theme_preference,
    'email_verified', v_profile.email_verified,
    'created_at', v_profile.created_at,
    'is_demo', v_profile.is_demo,
    'stats', jsonb_build_object(
      'quizzes', (select count(*) from public.quizzes q where q.owner_id = v_profile.id),
      'public_quizzes', (select count(*) from public.quizzes q where q.owner_id = v_profile.id and q.status = 'published' and q.visibility = 'public'),
      'hosted_sessions', (select count(*) from public.sessions s where s.host_id = v_profile.id),
      'participants', (
        select count(distinct p.id)
        from public.participants p
        join public.sessions s on s.id = p.session_id
        where s.host_id = v_profile.id
      )
    ),
    'public_quizzes', coalesce((
      select jsonb_agg(public.quiz_summary_json(q) order by coalesce(q.published_at, q.created_at) desc)
      from public.quizzes q
      where q.owner_id = v_profile.id and q.status = 'published' and q.visibility = 'public'
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.dashboard_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  select * into v_profile from public.profiles where id = v_uid;
  return jsonb_build_object(
    'profile', public.profile_json(v_uid),
    'stats', jsonb_build_object(
      'quizzes', (select count(*) from public.quizzes where owner_id = v_uid),
      'published', (select count(*) from public.quizzes where owner_id = v_uid and status = 'published'),
      'drafts', (select count(*) from public.quizzes where owner_id = v_uid and status = 'draft'),
      'sessions', (
        select count(*) from public.sessions s
        join public.quizzes q on q.id = s.quiz_id where q.owner_id = v_uid
      ),
      'participants', (
        select count(distinct coalesce(p.user_id::text, p.id))
        from public.participants p
        join public.sessions s on s.id = p.session_id
        join public.quizzes q on q.id = s.quiz_id
        where q.owner_id = v_uid
      ),
      'answers', (
        select count(*) from public.answers a
        join public.sessions s on s.id = a.session_id
        join public.quizzes q on q.id = s.quiz_id
        where q.owner_id = v_uid
      ),
      'avg_accuracy', (
        select coalesce(round(avg(r.accuracy)), 0)
        from public.results r
        join public.sessions s on s.id = r.session_id
        join public.quizzes q on q.id = s.quiz_id
        where q.owner_id = v_uid
      )
    ),
    'recentQuizzes', coalesce((
      select jsonb_agg(public.quiz_summary_json(q) order by q.updated_at desc)
      from (
        select * from public.quizzes where owner_id = v_uid order by updated_at desc limit 5
      ) q
    ), '[]'::jsonb),
    'recentSessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id,
        'room_id', s.room_id,
        'quiz_id', s.quiz_id,
        'quiz_title', coalesce(s.quiz_snapshot ->> 'title', 'Quiz'),
        'cover_image', coalesce(s.quiz_snapshot ->> 'cover_image', ''),
        'status', s.status,
        'started_at', s.started_at,
        'ended_at', s.ended_at,
        'participant_count', (select count(*) from public.participants p where p.session_id = s.id),
        'top_score', (select coalesce(max(p.score), 0) from public.participants p where p.session_id = s.id)
      ) order by s.started_at desc)
      from (
        select s.* from public.sessions s
        where s.quiz_id in (select id from public.quizzes where owner_id = v_uid)
        order by s.started_at desc limit 4
      ) s
    ), '[]'::jsonb),
    'activity', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.created_at desc)
      from (
        select * from public.activity where user_id = v_uid order by created_at desc limit 8
      ) a
    ), '[]'::jsonb)
  );
end;
$$;

-- ── Analytics ──────────────────────────────────────────────────
create or replace function public.quiz_analytics(p_quiz_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_quiz public.quizzes;
  v_timeline jsonb;
  v_questions jsonb;
  v_top jsonb;
begin
  select * into v_quiz from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'Quiz not found.' using errcode = 'P0002';
  end if;
  if v_quiz.owner_id <> v_uid then
    raise exception 'Only the creator can view analytics.' using errcode = '42501';
  end if;

  with ss as (
    select s.id, coalesce(s.ended_at, s.started_at) as at
    from public.sessions s
    where s.quiz_id = p_quiz_id and s.status = 'ended'
  ),
  days as (
    select date_trunc('day', at) as day, count(*)::int as sessions from ss group by 1
  ),
  day_players as (
    select date_trunc('day', ss.at) as day, count(p.id)::int as players
    from ss join public.participants p on p.session_id = ss.id group by 1
  ),
  day_scores as (
    select date_trunc('day', ss.at) as day, coalesce(round(avg(r.score)), 0)::int as avg_score
    from ss join public.results r on r.session_id = ss.id group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(d.day, 'YYYY-MM-DD'),
      'sessions', d.sessions,
      'players', coalesce(dp.players, 0),
      'avg_score', coalesce(ds.avg_score, 0)
    ) order by d.day), '[]'::jsonb)
  into v_timeline
  from days d
  left join day_players dp on dp.day = d.day
  left join day_scores ds on ds.day = d.day;

  select coalesce(jsonb_agg(jsonb_build_object(
      'session_question_id', x.sq_id,
      'question_id', x.question_id,
      'index', x.min_index,
      'prompt', x.prompt,
      'type', x.type,
      'answers', x.answers,
      'correct', x.correct,
      'accuracy', case when x.answers = 0 then 0 else round(100.0 * x.correct / x.answers) end,
      'avg_time_ms', case when x.answers = 0 then 0 else round(x.time_total / x.answers) end
    ) order by x.min_index), '[]'::jsonb)
  into v_questions
  from (
    select
      sq.question_id,
      min(sq.id) as sq_id,
      min(sq.index) as min_index,
      min(sq.question_snapshot ->> 'prompt') as prompt,
      min(sq.question_snapshot ->> 'type') as type,
      count(a.id)::int as answers,
      count(a.id) filter (where a.is_correct)::int as correct,
      coalesce(sum(a.time_ms), 0)::bigint as time_total
    from public.session_questions sq
    join public.sessions s on s.id = sq.session_id
    left join public.answers a on a.session_question_id = sq.id
    where s.quiz_id = p_quiz_id
    group by sq.question_id
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'name', p.name,
      'avatar_url', p.avatar_url,
      'score', p.score,
      'session_id', p.session_id,
      'joined_at', p.joined_at
    ) order by p.score desc), '[]'::jsonb)
  into v_top
  from (
    select p.* from public.participants p
    join public.sessions s on s.id = p.session_id
    where s.quiz_id = p_quiz_id
    order by p.score desc limit 10
  ) p;

  return jsonb_build_object(
    'quiz', public.quiz_summary_json(v_quiz),
    'totals', jsonb_build_object(
      'sessions', (select count(*) from public.sessions where quiz_id = p_quiz_id),
      'completed_sessions', (select count(*) from public.sessions where quiz_id = p_quiz_id and status = 'ended'),
      'participants', (
        select count(distinct coalesce(p.user_id::text, p.id))
        from public.participants p join public.sessions s on s.id = p.session_id
        where s.quiz_id = p_quiz_id
      ),
      'answers', (
        select count(*) from public.answers a join public.sessions s on s.id = a.session_id
        where s.quiz_id = p_quiz_id
      ),
      'avg_score', (
        select coalesce(round(avg(r.score)), 0) from public.results r
        join public.sessions s on s.id = r.session_id where s.quiz_id = p_quiz_id
      ),
      'avg_accuracy', (
        select coalesce(round(avg(r.accuracy)), 0) from public.results r
        join public.sessions s on s.id = r.session_id where s.quiz_id = p_quiz_id
      ),
      'completion_rate', (
        select case when count(*) = 0 then 0
          else round(100.0 * count(*) filter (where status = 'ended') / count(*)) end
        from public.sessions where quiz_id = p_quiz_id
      ),
      'avg_time_ms', (
        select coalesce(round(avg(a.time_ms)), 0) from public.answers a
        join public.sessions s on s.id = a.session_id where s.quiz_id = p_quiz_id
      )
    ),
    'timeline', v_timeline,
    'question_stats', v_questions,
    'top_participants', v_top,
    'score_distribution', jsonb_build_array(
      jsonb_build_object('label', '0–24%', 'count', (select count(*) from public.results r join public.sessions s on s.id = r.session_id where s.quiz_id = p_quiz_id and r.accuracy < 25)),
      jsonb_build_object('label', '25–49%', 'count', (select count(*) from public.results r join public.sessions s on s.id = r.session_id where s.quiz_id = p_quiz_id and r.accuracy >= 25 and r.accuracy < 50)),
      jsonb_build_object('label', '50–74%', 'count', (select count(*) from public.results r join public.sessions s on s.id = r.session_id where s.quiz_id = p_quiz_id and r.accuracy >= 50 and r.accuracy < 75)),
      jsonb_build_object('label', '75–99%', 'count', (select count(*) from public.results r join public.sessions s on s.id = r.session_id where s.quiz_id = p_quiz_id and r.accuracy >= 75 and r.accuracy < 100)),
      jsonb_build_object('label', '100%', 'count', (select count(*) from public.results r join public.sessions s on s.id = r.session_id where s.quiz_id = p_quiz_id and r.accuracy = 100))
    ),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id,
        'started_at', s.started_at,
        'ended_at', s.ended_at,
        'status', s.status,
        'participants', (select count(*) from public.participants p where p.session_id = s.id),
        'winner_name', coalesce((select p.name from public.participants p where p.session_id = s.id order by p.score desc limit 1), '—'),
        'winner_score', (select coalesce(max(p.score), 0) from public.participants p where p.session_id = s.id)
      ) order by s.started_at desc)
      from (
        select * from public.sessions where quiz_id = p_quiz_id order by started_at desc limit 12
      ) s
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.user_analytics()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_per_quiz jsonb;
  v_timeline jsonb;
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;

  select coalesce(jsonb_agg(row_json order by (row_json ->> 'session_count')::int desc), '[]'::jsonb)
  into v_per_quiz
  from (
    select public.quiz_summary_json(q) || jsonb_build_object(
      'session_count', (select count(*) from public.sessions s where s.quiz_id = q.id),
      'avg_accuracy', (
        select coalesce(round(avg(r.accuracy)), 0)
        from public.results r join public.sessions s on s.id = r.session_id
        where s.quiz_id = q.id
      ),
      'participant_count', (
        select count(distinct coalesce(p.user_id::text, p.id))
        from public.participants p join public.sessions s on s.id = p.session_id
        where s.quiz_id = q.id
      )
    ) as row_json
    from public.quizzes q
    where q.owner_id = v_uid
  ) t;

  with base as (
    select s.id, s.started_at
    from public.sessions s
    join public.quizzes q on q.id = s.quiz_id
    where q.owner_id = v_uid
  ),
  days as (
    select date_trunc('day', started_at) as day, count(*)::int as sessions
    from base group by 1
  ),
  day_players as (
    select date_trunc('day', b.started_at) as day, count(p.id)::int as players
    from base b join public.participants p on p.session_id = b.id
    group by 1
  ),
  combined as (
    select d.day, d.sessions, coalesce(dp.players, 0) as players
    from days d left join day_players dp on dp.day = d.day
    order by d.day desc limit 21
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(day, 'YYYY-MM-DD'),
      'sessions', sessions,
      'players', players
    ) order by day), '[]'::jsonb)
  into v_timeline
  from combined;

  return jsonb_build_object(
    'totals', jsonb_build_object(
      'quizzes', (select count(*) from public.quizzes where owner_id = v_uid),
      'published', (select count(*) from public.quizzes where owner_id = v_uid and status = 'published'),
      'sessions', (
        select count(*) from public.sessions s join public.quizzes q on q.id = s.quiz_id
        where q.owner_id = v_uid
      ),
      'participants', (
        select count(distinct coalesce(p.user_id::text, p.id))
        from public.participants p join public.sessions s on s.id = p.session_id
        join public.quizzes q on q.id = s.quiz_id where q.owner_id = v_uid
      ),
      'answers', (
        select count(*) from public.answers a join public.sessions s on s.id = a.session_id
        join public.quizzes q on q.id = s.quiz_id where q.owner_id = v_uid
      ),
      'avg_accuracy', (
        select coalesce(round(avg(r.accuracy)), 0)
        from public.results r join public.sessions s on s.id = r.session_id
        join public.quizzes q on q.id = s.quiz_id where q.owner_id = v_uid
      )
    ),
    'per_quiz', v_per_quiz,
    'timeline', v_timeline
  );
end;
$$;

create or replace function public.activity_feed(p_limit integer default 10)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc), '[]'::jsonb)
  from (
    select * from public.activity
    where user_id = auth.uid()
    order by created_at desc
    limit greatest(1, least(200, coalesce(p_limit, 10)))
  ) a;
$$;

-- ── Templates ──────────────────────────────────────────────────
create or replace function public.list_templates()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]'::jsonb)
  from public.templates t;
$$;

create or replace function public.create_quiz_from_template(p_template_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tpl public.templates;
  v_payload jsonb;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  select * into v_tpl from public.templates where id = p_template_id;
  if not found then
    raise exception 'Template not found.' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'title', v_tpl.title,
    'description', v_tpl.description,
    'category', v_tpl.category,
    'visibility', 'private',
    'status', 'draft',
    'cover_image', '',
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'type', coalesce(q ->> 'type', 'mcq'),
        'prompt', coalesce(q ->> 'prompt', 'Untitled question'),
        'time_limit', coalesce((q ->> 'time_limit')::int, 20),
        'points', coalesce((q ->> 'points')::int, 1000),
        'options', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', 'tpl_q' || qi || '_o' || oi,
            'text', opt,
            'is_correct', (oi - 1) = coalesce((q ->> 'correct')::int, 0)
          ) order by oi)
          from jsonb_array_elements_text(coalesce(q -> 'options', '[]'::jsonb)) with ordinality as o(opt, oi)
        ), '[]'::jsonb),
        'accepted_answers', coalesce(q -> 'accepted_answers', '[]'::jsonb),
        'explanation', coalesce(q ->> 'explanation', '')
      ) order by qi)
      from jsonb_array_elements(v_tpl.questions) with ordinality as tq(q, qi)
    ), '[]'::jsonb)
  ) into v_payload;

  return public.save_quiz(v_payload);
end;
$$;

create or replace function public.session_history()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id,
      'quiz_id', s.quiz_id,
      'quiz_title', coalesce(s.quiz_snapshot ->> 'title', 'Quiz'),
      'cover_image', coalesce(s.quiz_snapshot ->> 'cover_image', ''),
      'started_at', s.started_at,
      'ended_at', s.ended_at,
      'status', s.status,
      'role', case when s.host_id = v_uid then 'host' else 'player' end,
      'participants', (select count(*) from public.participants p where p.session_id = s.id)
    ) order by s.started_at desc)
    from (
      select * from public.sessions where host_id = v_uid
      union
      select s.* from public.sessions s
      join public.participants p on p.session_id = s.id
      where p.user_id = v_uid and s.host_id is distinct from v_uid
    ) s
  ), '[]'::jsonb);
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────
revoke all on function public.save_quiz(jsonb) from public;
revoke all on function public.delete_quiz(text) from public;
revoke all on function public.set_quiz_status(text, text) from public;
revoke all on function public.duplicate_quiz(text) from public;
revoke all on function public.dashboard_data() from public;
revoke all on function public.quiz_analytics(text) from public;
revoke all on function public.user_analytics() from public;
revoke all on function public.activity_feed(integer) from public;
revoke all on function public.create_quiz_from_template(text) from public;
revoke all on function public.session_history() from public;

grant execute on function public.get_quiz(text) to anon, authenticated;
grant execute on function public.list_public_quizzes(text, text, text, integer, integer) to anon, authenticated;
grant execute on function public.list_my_quizzes() to authenticated;
grant execute on function public.public_stats() to anon, authenticated;
grant execute on function public.get_profile(uuid) to anon, authenticated;
grant execute on function public.list_templates() to anon, authenticated;
grant execute on function public.save_quiz(jsonb) to authenticated;
grant execute on function public.delete_quiz(text) to authenticated;
grant execute on function public.set_quiz_status(text, text) to authenticated;
grant execute on function public.duplicate_quiz(text) to authenticated;
grant execute on function public.dashboard_data() to authenticated;
grant execute on function public.quiz_analytics(text) to authenticated;
grant execute on function public.user_analytics() to authenticated;
grant execute on function public.activity_feed(integer) to authenticated;
grant execute on function public.create_quiz_from_template(text) to authenticated;
grant execute on function public.session_history() to authenticated;
