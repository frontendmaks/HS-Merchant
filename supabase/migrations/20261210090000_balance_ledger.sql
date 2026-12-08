-- Резерв балансу під замовлення маркетплейсів.
--
-- Майданчик не списує комісію в мить замовлення: він утримує її, і далі є
-- дві дороги. Замовлення доставлене — утримане списується остаточно.
-- Скасоване чи повернене — повертається на баланс. До того часу гроші на
-- рахунку формально є, але розпоряджатися ними вже не можна.
--
-- Мерчант повторює цю логіку в себе, щоб «скільки лишилось» означало те
-- саме, що й у кабінеті: один рядок на замовлення, і в ньому видно, на
-- якій із трьох доріг воно зараз.
--
-- Рядок переживає зміну стадії, бо важлива не лише сума, а й дата: коли
-- саме списали. Без неї не відняти від цифри, переписаної з кабінету,
-- тільки те, що сталося після неї.
create table if not exists public.balance_ledger (
  order_id   uuid primary key references public.orders(id) on delete cascade,
  platform   text not null,
  kind       text not null check (kind in ('hold', 'charge', 'release')),
  amount     numeric not null default 0,
  stage      text,
  held_at    timestamptz not null default now(),
  settled_at timestamptz
);

create index if not exists balance_ledger_platform_idx
  on public.balance_ledger (platform, kind, settled_at desc);

alter table public.balance_ledger enable row level security;
revoke all on table public.balance_ledger from public, anon, authenticated;

-- Звести реєстр із замовленнями й одразу віддати підсумок.
--
-- Функція ідемпотентна: її можна ганяти хоч щогодини, рядок змінюється
-- тільки там, де змінилась стадія або сума комісії.
--
-- Дата списання береться з самого замовлення, а не з моменту запуску:
-- інакше перший же запуск оголосив би, що сьогодні списано все за півроку.
create or replace function public.sync_balance_ledger()
returns table (
  platform        text,
  reserved        numeric,
  reserved_orders integer,
  charged_since   numeric,
  charged_orders  integer,
  released_since  numeric,
  released_orders integer,
  since           timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.balance_ledger as l (order_id, platform, kind, amount, stage, settled_at)
  select
    o.id,
    o.platform,
    case
      when o.stage = 'delivered' then 'charge'
      when o.stage in ('canceled', 'returned') then 'release'
      else 'hold'
    end,
    coalesce(o.commission, 0),
    o.stage,
    case
      when o.stage in ('delivered', 'canceled', 'returned')
        then coalesce(o.np_delivered_at, o.updated_at, o.created_at)
    end
  from public.orders o
  where o.platform in ('rozetka', 'prom', 'maudau')
  on conflict (order_id) do update
    set kind       = excluded.kind,
        amount     = excluded.amount,
        stage      = excluded.stage,
        settled_at = case when l.kind = excluded.kind then l.settled_at else excluded.settled_at end
    where l.kind is distinct from excluded.kind
       or l.amount is distinct from excluded.amount
       or l.stage is distinct from excluded.stage;

  return query
  select
    p.platform,
    coalesce(sum(l.amount) filter (where l.kind = 'hold'), 0)::numeric,
    count(*) filter (where l.kind = 'hold')::integer,
    coalesce(sum(l.amount) filter (where l.kind = 'charge' and l.settled_at >= s.since), 0)::numeric,
    count(*) filter (where l.kind = 'charge' and l.settled_at >= s.since)::integer,
    coalesce(sum(l.amount) filter (where l.kind = 'release' and l.settled_at >= s.since), 0)::numeric,
    count(*) filter (where l.kind = 'release' and l.settled_at >= s.since)::integer,
    s.since
  from (values ('rozetka'), ('prom'), ('maudau')) as p(platform)
  cross join lateral (
    select coalesce(
      (select mb.noted_at from public.marketplace_balances mb where mb.platform = p.platform),
      now() - interval '30 days'
    ) as since
  ) s
  left join public.balance_ledger l on l.platform = p.platform
  group by p.platform, s.since;
end;
$$;

revoke all on function public.sync_balance_ledger() from public, anon, authenticated;
