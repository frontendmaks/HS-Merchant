-- Лічильники меню — по вкладках, а не однією купою.
--
-- Доти «Замовлення» несли два числа, рахованих по всій таблиці замовлень
-- маркетплейсними статусами. «Комплектується» в них значить Rozetka, але
-- так само зветься етап складу в замовленнях із сайту — і вони потрапляли
-- в те саме число. Разом виходило «99+», яке не казало ні про що й нікуди
-- не вело: куди йти з ним, залежало від того, що саме в ньому лежить.
--
-- Тепер кожна вкладка несе своє: маркетплейси — свої статуси, сайт — те,
-- що ще не пішло на комплектацію, сети — скільки лишилось обдзвонити.
create or replace function public.merchant_nav_counts_v2(
  p_user_id uuid,
  p_new text[],
  p_processing text[],
  p_market_platforms text[],
  p_site_platforms text[],
  -- Докуди назад дивимось у чергу сайту — той самий горизонт, що й на сторінці
  p_horizon date,
  -- Назви сетів так, як вони стоять у назві угоди
  p_sets text[]
) returns jsonb language sql stable security invoker set search_path='' as $$
  with site as (
    select o.*,
      -- Сет живе у власному списку, поки його не підтвердили дзвінком
      (exists (select 1 from unnest(p_sets) s where o.deal_title ilike '%'||s||'%')) as is_set
    from public.orders o
    where o.platform = any(p_site_platforms)
  )
  select jsonb_build_object(
    'requests', (
      select jsonb_build_object(
        'new', count(*) filter (where r.status='new'),
        'inProgress', count(*) filter (where r.status='in_progress'))
      from public.requests r
      join public.request_assignees a on a.request_id=r.id
      where a.user_id=p_user_id),
    'marketplace', (
      select jsonb_build_object(
        'new', count(*) filter (where status = any(p_new)),
        'processing', count(*) filter (where status = any(p_processing)))
      from public.orders where platform = any(p_market_platforms)),
    'site', (
      select jsonb_build_object(
        'queue', count(*) filter (where auto_problem is null),
        'attention', count(*) filter (where auto_problem is not null))
      from site
      where status in ('В обробці','ПЕРЕДЗАМОВЛЕННЯ')
        -- Нова Пошта без дати — окрема черга, дня вона ще не має
        and not (shipping='np' and delivery_date is null)
        and delivery_date >= p_horizon
        and not (is_set and coalesce(call_status,'') <> 'confirmed')),
    'sets', (
      select jsonb_build_object('todo', count(*))
      from site
      where is_set
        and coalesce(call_status,'') in ('','no_answer')
        and status <> 'Скасовано'),
    'chats', (
      select jsonb_build_object('unread', coalesce(sum(unread),0))
      from public.chat_threads where unread > 0)
  )
$$;

revoke all on function public.merchant_nav_counts_v2(uuid,text[],text[],text[],text[],date,text[])
  from public, anon, authenticated;
grant execute on function public.merchant_nav_counts_v2(uuid,text[],text[],text[],text[],date,text[])
  to service_role;

drop function if exists public.merchant_nav_counts(uuid,text[],text[]);
