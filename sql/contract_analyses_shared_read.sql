-- All users with the full admin or user role can review every contract analysis.
-- Upload and creation remain restricted to the initiating user.
alter policy contract_analyses_read on public.contract_analyses
  using ((select public.current_app_role()) in ('admin', 'user'));

alter policy contract_analyses_storage_read on storage.objects
  using (bucket_id = 'contract-analyses'
    and (select public.current_app_role()) in ('admin', 'user')
    and exists (
      select 1 from public.contract_analyses a
      where a.id::text = split_part(name, '/', 1)
        and name in (a.original_path, a.revised_path)
    ));
