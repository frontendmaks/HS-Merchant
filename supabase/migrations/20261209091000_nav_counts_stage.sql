-- Лічильники меню — за стадією, а не за статусом майданчика.
--
-- «Опрацьовуються: 5» у боковому меню були чотири замовлення Prom, які
-- отримали ще в листопаді, і одне MauDau з серпня: Prom стадії доставки не
-- має, тож його статус лишається «Прийнято» назавжди. Число звало зайнятись
-- тим, де від нас уже нічого не залежить.
--
-- Стадію рахує колонка orders.stage — зі статусу, накладної й того, що про
-- накладну каже Нова Пошта. Тому переліки статусів цій функції більше не
-- потрібні: вона питає стадію.
create or replace function public.merchant_nav_counts_v3(
  p_user_id uuid,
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
        'new', count(*) filter (where stage = 'new'),
        'processing', count(*) filter (where stage = 'processing'))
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

revoke all on function public.merchant_nav_counts_v3(uuid,text[],text[],date,text[])
  from public, anon, authenticated;
grant execute on function public.merchant_nav_counts_v3(uuid,text[],text[],date,text[])
  to service_role;

drop function if exists public.merchant_nav_counts_v2(uuid,text[],text[],text[],text[],date,text[]);
