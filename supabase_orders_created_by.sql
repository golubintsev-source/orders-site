-- Автор создания заказа нужен для распределения заказов по менеджерам магазина.
alter table public.orders
  add column if not exists created_by text;

comment on column public.orders.created_by is
  'Email пользователя, создавшего заказ. Заполняется автоматически при вставке.';

-- Сначала берём явную запись «Заказ создан». Для старых заказов, созданных до
-- появления такой записи, используем самого первого автора в истории заказа.
with explicit_creators as (
  select distinct on (h.order_id)
    h.order_id,
    nullif(lower(btrim(h.user_email)), '') as user_email
  from public.order_history as h
  where lower(btrim(h.comment)) = 'заказ создан'
  order by h.order_id, h.created_at asc, h.id asc
), first_history_authors as (
  select distinct on (h.order_id)
    h.order_id,
    nullif(lower(btrim(h.user_email)), '') as user_email
  from public.order_history as h
  where nullif(btrim(h.user_email), '') is not null
  order by h.order_id, h.created_at asc, h.id asc
), creators as (
  select
    o.id as order_id,
    coalesce(explicit.user_email, first_history.user_email) as user_email
  from public.orders as o
  left join explicit_creators as explicit on explicit.order_id = o.id
  left join first_history_authors as first_history on first_history.order_id = o.id
)
update public.orders as o
set created_by = creator.user_email
from creators as creator
where nullif(btrim(o.created_by), '') is null
  and creator.order_id = o.id
  and creator.user_email is not null;

create or replace function public.set_order_created_by()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  jwt_email text;
begin
  jwt_email := nullif(lower(btrim(auth.jwt() ->> 'email')), '');
  new.created_by := coalesce(jwt_email, nullif(lower(btrim(new.created_by)), ''));
  return new;
end;
$$;

drop trigger if exists orders_set_created_by on public.orders;
create trigger orders_set_created_by
before insert on public.orders
for each row
execute function public.set_order_created_by();
