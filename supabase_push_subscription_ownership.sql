-- Одна браузерная push-подписка может принадлежать только текущему пользователю.
-- Неоднозначные старые подписки безопасно удаляются: клиент восстановит подписку
-- при следующем открытии приложения под текущим аккаунтом.

delete from public.push_subscriptions as ps
using (
  select endpoint
  from public.push_subscriptions
  group by endpoint
  having count(distinct user_id) > 1
) as duplicated
where ps.endpoint = duplicated.endpoint;

create unique index if not exists idx_push_subscriptions_endpoint_unique
  on public.push_subscriptions (endpoint);

create or replace function public.claim_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default ''
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
begin
  if current_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if nullif(btrim(p_endpoint), '') is null
     or nullif(btrim(p_p256dh), '') is null
     or nullif(btrim(p_auth), '') is null then
    raise exception 'Invalid push subscription' using errcode = '22023';
  end if;

  -- Endpoint является секретным идентификатором конкретной подписки браузера.
  -- Переносим его от прежнего аккаунта к аккаунту текущей сессии атомарно.
  delete from public.push_subscriptions
  where endpoint = p_endpoint;

  insert into public.push_subscriptions (
    user_id,
    endpoint,
    p256dh,
    auth,
    user_agent,
    updated_at
  ) values (
    current_user_id,
    p_endpoint,
    p_p256dh,
    p_auth,
    coalesce(p_user_agent, ''),
    now()
  );
end;
$$;

revoke all on function public.claim_push_subscription(text, text, text, text)
  from public, anon;
grant execute on function public.claim_push_subscription(text, text, text, text)
  to authenticated;
