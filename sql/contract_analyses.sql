-- Apply before deploying the contract analysis UI/API.
create table if not exists public.contract_analyses (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  created_by uuid not null default auth.uid() references auth.users(id),
  original_name text not null,
  original_path text not null,
  revised_path text,
  status text not null default 'pending' check (status in ('pending', 'working', 'ready', 'error')),
  findings jsonb not null default '[]'::jsonb,
  error_message text,
  constraint contract_analyses_path_check check (original_path = id::text || '/original.docx'),
  constraint contract_analyses_revised_path_check check (revised_path is null or revised_path = id::text || '/revised.docx')
);

create index if not exists contract_analyses_created_at_idx on public.contract_analyses (created_at desc);
alter table public.contract_analyses enable row level security;
create policy contract_analyses_read on public.contract_analyses for select to authenticated
  using ((select public.current_app_role()) in ('admin', 'user'));
create policy contract_analyses_insert on public.contract_analyses for insert to authenticated
  with check (created_by = (select auth.uid()) and (select public.current_app_role()) in ('admin', 'user')
    and status = 'pending' and revised_path is null and findings = '[]'::jsonb);
grant select, insert on public.contract_analyses to authenticated;
create policy contract_analyses_delete_pending on public.contract_analyses for delete to authenticated
  using (created_by = (select auth.uid()) and status = 'pending');
grant delete on public.contract_analyses to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contract-analyses', 'contract-analyses', false, 5242880,
        array['application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;

create policy contract_analyses_storage_read on storage.objects for select to authenticated
  using (bucket_id = 'contract-analyses' and (select public.current_app_role()) in ('admin', 'user')
    and exists (select 1 from public.contract_analyses a where a.id::text = split_part(name, '/', 1)
      and name in (a.original_path, a.revised_path)));
create policy contract_analyses_storage_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'contract-analyses' and (select public.current_app_role()) in ('admin', 'user')
    and exists (select 1 from public.contract_analyses a where a.original_path = name
      and a.created_by = (select auth.uid()) and a.status = 'pending'));
