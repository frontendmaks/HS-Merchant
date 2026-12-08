-- Журнал внесених цифр балансу.
--
-- marketplace_balances тримає поточну цифру — ту, з якої рахують. Але в
-- журналі потрібна й попередня: без неї не видно, коли рахунок поповнили
-- і на скільки, а саме це й відрізняє поповнення від того, що хтось
-- виправив описку.
--
-- Тому кожна внесена цифра лягає сюди окремим рядком і більше не
-- змінюється.
create table if not exists public.balance_notes (
  id       bigserial primary key,
  platform text not null,
  amount   numeric not null,
  noted_at timestamptz not null default now(),
  noted_by uuid references public.profiles(id) on delete set null
);

create index if not exists balance_notes_platform_idx
  on public.balance_notes (platform, noted_at desc);

alter table public.balance_notes enable row level security;
revoke all on table public.balance_notes from public, anon, authenticated;

-- Те, що вже внесли, переносимо, щоб журнал не починався з порожнечі
insert into public.balance_notes (platform, amount, noted_at, noted_by)
select mb.platform, mb.amount, mb.noted_at, mb.noted_by
from public.marketplace_balances mb
where not exists (
  select 1 from public.balance_notes n
  where n.platform = mb.platform and n.noted_at = mb.noted_at
);
