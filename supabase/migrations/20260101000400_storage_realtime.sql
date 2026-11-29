-- ═══════════════════════════════════════════════════════════════
-- MD LABS QUIZ — storage buckets, policies and realtime
-- ═══════════════════════════════════════════════════════════════

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('quiz-assets', 'quiz-assets', true, 2097152,
    array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']),
  ('avatars', 'avatars', true, 2097152,
    array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Anyone may view uploaded quiz covers / question images / avatars.
drop policy if exists "mdlabs assets public read" on storage.objects;
create policy "mdlabs assets public read" on storage.objects
  for select using (bucket_id in ('quiz-assets', 'avatars'));

-- Signed-in users may only write inside a folder named after their user id.
drop policy if exists "mdlabs assets owner insert" on storage.objects;
create policy "mdlabs assets owner insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('quiz-assets', 'avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "mdlabs assets owner update" on storage.objects;
create policy "mdlabs assets owner update" on storage.objects
  for update to authenticated
  using (
    bucket_id in ('quiz-assets', 'avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id in ('quiz-assets', 'avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "mdlabs assets owner delete" on storage.objects;
create policy "mdlabs assets owner delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('quiz-assets', 'avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Realtime: room rows are the change signal used by host/play screens.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.rooms;
    exception
      when duplicate_object then null;
      when others then null;
    end;
  end if;
end $$;
