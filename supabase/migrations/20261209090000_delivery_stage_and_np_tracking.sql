/*
 * Де замовлення насправді.
 *
 * Статус у таблиці — це слово майданчика, і воно відстає або не змінюється
 * взагалі. Prom не має стадії доставки: замовлення лишається «Прийнято»
 * назавжди, навіть коли посилку отримали тиждень тому. MauDau лишав
 * «На доставці» від серпня. Через це картка «В процесі» рахувала
 * доставлені замовлення, а фільтри показували не те, що написано.
 *
 * Тому стадію рахує база з трьох джерел: статус майданчика, наявність
 * накладної і статус тієї накладної в Новій Пошті. Пошта — єдине джерело,
 * яке не бреше: вона знає, що посилку отримали.
 *
 * Переліки статусів тут повторюють lib/order-statuses.ts і
 * lib/bitrix-stages.ts. Тест tests/order-stage.test.ts звіряє ці два
 * списки, щоб вони не розійшлись.
 */

alter table public.orders
  add column if not exists np_status_code smallint,
  add column if not exists np_status text,
  add column if not exists np_tracked_at timestamptz,
  add column if not exists np_delivered_at timestamptz;

comment on column public.orders.np_status_code is
  'Код статусу накладної в Новій Пошті (TrackingDocument.getStatusDocuments)';

alter table public.orders drop column if exists stage;

alter table public.orders add column stage text generated always as (
  case
    -- «Не вдалося» — та сама смерть замовлення, тільки з іншого боку
    when status in ('Скасовано', 'Не вдалося') then 'canceled'

    -- Отримано: 9 отримано, 10 готівкою, 11 безготівково, 106 грошовий переказ.
    -- Сайт зве доставлене «Виконано»: статуси там — стадії воронки Бітрікса
    when status in ('Доставлено', 'Виконано')
      or np_status_code in (9, 10, 11, 106) then 'delivered'

    -- Повернення: 102 і 103 відмова, 105 припинено зберігання,
    -- 111 невдала доставка, 112 відмова від доставки
    when status in ('Повернуто', 'Повернено')
      or np_status_code in (102, 103, 105, 111, 112) then 'returned'

    -- У дорозі: 4/41 у місті-відправнику, 5 в дорозі, 6 у місті-одержувачі,
    -- 7/8 прибуло у відділення, 101 у кур'єра, 104 змінено адресу
    when np_status_code in (4, 41, 5, 6, 7, 8, 101, 104) then 'shipping'
    when status in (
      'На доставці', 'Прибуло',
      'Передано в доставку', 'Доставляється', 'Чекає в пункті',
      'В дорозі'
    ) then 'shipping'
    /* Накладна означає передачу кур'єру — але лише на маркетплейсах, де
       замовлення після неї веде майданчик. Замовлення з сайту ми ведемо
       самі, і накладну там друкують ще на комплектації. */
    when platform in ('maudau', 'rozetka', 'prom')
      and regexp_replace(coalesce(ttn, ''), '\s', '', 'g') ~ '^\d{10,}$' then 'shipping'

    when status in ('Нове', 'Не оброблено') then 'new'
    else 'processing'
  end
) stored;

comment on column public.orders.stage is
  'Де замовлення насправді: new | processing | shipping | delivered | returned | canceled';

create index if not exists orders_stage_idx on public.orders (stage, platform, order_date desc);

/* Черга відстеження: накладні, які ще можуть змінити стан */
create index if not exists orders_np_tracking_idx
  on public.orders (np_tracked_at nulls first)
  where ttn is not null and status <> 'Скасовано';
