-- All admin/user members can remove completed or pending analyses and their documents.
-- A running analysis stays protected until the worker finishes writing its result.
alter policy contract_analyses_delete_pending on public.contract_analyses
  using ((select public.current_app_role()) in ('admin', 'user') and status <> 'working');

create policy contract_analyses_storage_delete on storage.objects for delete to authenticated
  using (bucket_id = 'contract-analyses'
    and (select public.current_app_role()) in ('admin', 'user')
    and exists (
      select 1 from public.contract_analyses a
      where a.id::text = split_part(name, '/', 1)
        and name in (a.original_path, a.revised_path)
        and a.status <> 'working'
    ));
