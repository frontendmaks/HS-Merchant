-- Баланси майданчиків: те, що читається саме, і те, що вносять руками.
--
-- Баланс через API віддає лише Rozetka. Prom у своєму API має товари,
-- замовлення й клієнтів, MauDau — жодного фінансового маршруту: перевірено
-- запитами, обидва відповідають 404 на будь-яку адресу з грошима. Тому для
-- них лишається цифра з кабінету, внесена руками, — і вона чесно підписана
-- датою, щоб ніхто не вважав її свіжою.
create table if not exists public.marketplace_balances (
  platform   text primary key,
  amount     numeric not null,
  noted_at   timestamptz not null default now(),
  noted_by   uuid references public.profiles(id) on delete set null
);

alter table public.marketplace_balances enable row level security;
revoke all on table public.marketplace_balances from public, anon, authenticated;

-- Коли по якому майданчику вже попереджали, щоб не писати про те саме щогодини.
--
-- Поріг запам'ятовується: про «менше 1000» кажемо раз, про «менше 500» —
-- ще раз, і більше не повторюємось, поки баланс не поповнять.
create table if not exists public.balance_alerts (
  platform    text primary key,
  threshold   integer not null,
  amount      numeric,
  notified_at timestamptz not null default now()
);

alter table public.balance_alerts enable row level security;
revoke all on table public.balance_alerts from public, anon, authenticated;
