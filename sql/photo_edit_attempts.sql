create table if not exists public.photo_edit_attempts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  created_by uuid not null default auth.uid() references auth.users(id),
  prompt text not null check (char_length(trim(prompt)) between 1 and 4000),
  source_path text not null,
  result_path text,
  status text not null default 'pending' check (status in ('pending', 'working', 'success', 'error')),
  cost_rub numeric,
  error_message text,
  constraint photo_edit_source_path_check check (source_path = id::text || '/source.jpg'),
  constraint photo_edit_result_path_check check (result_path is null or result_path = id::text || '/result.jpg')
);
create index if not exists photo_edit_attempts_recent_idx on public.photo_edit_attempts (created_at desc);
alter table public.photo_edit_attempts enable row level security;
create policy photo_edit_attempts_read on public.photo_edit_attempts for select to authenticated
  using ((select public.current_app_role()) in ('admin', 'user'));
create policy photo_edit_attempts_insert on public.photo_edit_attempts for insert to authenticated
  with check (created_by = (select auth.uid()) and (select public.current_app_role()) in ('admin', 'user')
    and status = 'pending' and result_path is null and cost_rub is null);
create policy photo_edit_attempts_mark_upload_error on public.photo_edit_attempts for update to authenticated
  using (created_by = (select auth.uid()) and status = 'pending')
  with check (created_by = (select auth.uid()) and status = 'error' and result_path is null);
grant select, insert, update(status, error_message, completed_at) on public.photo_edit_attempts to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photo-edit-attempts', 'photo-edit-attempts', false, 8388608, array['image/jpeg'])
on conflict (id) do nothing;
create policy photo_edit_attempts_storage_read on storage.objects for select to authenticated
  using (bucket_id = 'photo-edit-attempts' and (select public.current_app_role()) in ('admin', 'user')
    and exists (select 1 from public.photo_edit_attempts a where a.id::text = split_part(name, '/', 1)
      and name in (a.source_path, a.result_path)));
create policy photo_edit_attempts_storage_upload_source on storage.objects for insert to authenticated
  with check (bucket_id = 'photo-edit-attempts' and (select public.current_app_role()) in ('admin', 'user')
    and exists (select 1 from public.photo_edit_attempts a where a.source_path = name
      and a.created_by = (select auth.uid()) and a.status = 'pending'));
