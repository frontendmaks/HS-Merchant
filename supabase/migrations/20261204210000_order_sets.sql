-- Набори (сети) з сайту — окремий список для обдзвону.
--
-- Сайт заводить заявку на сет як передзамовлення без позицій: у Бітріксі
-- це угода «Передзамовлення <ім'я> - Різдвяний сет» із сумою й нічим
-- більше. Упізнати сет можна лише за назвою угоди, тож її й бережемо.
--
-- Результат дзвінка — свій для кожного замовлення: хто дзвонив, коли й чим
-- скінчилось. Порожнє поле означає «ще не дзвонили».

alter table public.orders
  add column if not exists deal_title text,
  add column if not exists call_status text
    check (call_status in ('no_answer', 'confirmed', 'declined')),
  add column if not exists called_at timestamptz,
  add column if not exists called_by text;

comment on column public.orders.deal_title is
  'Назва угоди в Бітріксі. За нею впізнаємо заявки на сети з сайту';
comment on column public.orders.call_status is
  'Результат дзвінка оператора по сету: no_answer, confirmed, declined; null — ще не дзвонили';
