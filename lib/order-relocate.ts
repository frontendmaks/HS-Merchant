/**
 * Перенесення замовлення на інший день.
 *
 * Раніше ми просто міняли дату в угоді. Для Мерчанта цього досить, а для
 * 1С — ні: вона забирає замовлення один раз, і змінена дата її вже не
 * стосується. Комплектувальники нового дня такого замовлення не бачили
 * зовсім.
 *
 * Тому перенесення — це не правка, а переїзд: на новий день народжується
 * окреме замовлення зі своїм номером і своєю угодою, а старе закривається.
 * Так його видно всім, хто дивиться на новий день, і 1С забирає його як
 * будь-яке інше.
 */
import { createServiceClient } from '@/lib/supabase/service'
import { randomBytes } from 'node:crypto'
import { bitrix } from '@/lib/bitrix'
import {
  FIELD, WAREHOUSE_ID, CATEGORY_ID, NEW_STAGE, ASSIGNED_BY, addDealOnce,
  updateDealChecked, measureFor, SHIPPING_NP, SHIPPING_DELIVERY,
} from '@/lib/bitrix-deal'
import { shippingOf } from '@/lib/order-shipping'
import { slotId } from '@/lib/bitrix-slots'
import { stageId, stageName } from '@/lib/bitrix-stages'
import { reserveNumber, releaseNumber, blockMovedNumber } from '@/lib/manual-register'
import { setProductOf } from '@/lib/order-sets'
import { manualKey } from '@/lib/set-fresh-deal'

type Service = ReturnType<typeof createServiceClient>

/** Причина, за якою старе замовлення закривається. Не втрата клієнта. */
export const RELOCATED_REASON = 'перенесено на інший день'

export interface Relocation {
  orderId: string
  number: number | null
  dealId: number | null
  note: string | null
}

interface DealRow {
  PRODUCT_ID?: number
  PRODUCT_NAME: string
  PRICE: number
  QUANTITY: number
  MEASURE_CODE?: number | string | null
  MEASURE_NAME?: string | null
}

export async function relocateOrder(
  service: Service,
  { orderId, toDate }: { orderId: string; toDate: string },
): Promise<Relocation | { error: string }> {
  const { data: order } = await service
    .from('orders').select('*').eq('id', orderId).single()

  if (!order) return { error: 'Замовлення не знайдено' }
  if (order.moved_to_order_id) return { error: 'Це замовлення вже перенесено' }
  if (order.delivery_date === toDate) return { error: 'Це та сама дата' }

  const customer = (order.customer_name as string) || 'замовлення'

  /*
   * Номер беремо першим.
   *
   * Якщо номерів на новий день не лишилось, переносити нікуди: краще
   * відмовити одразу, ніж створити угоду, яку склад не знайде за номером.
   */
  /*
   * Ключ цього переїзду.
   *
   * Замовлення те саме, а угода нова, тож до ключа замовлення додаємо
   * день, на який переносимо: двічі перенести на той самий день не
   * можна, і повтор після помилки знайде ту саму угоду.
   */
  const relocateKey = `${order.external_id ?? order.id}@${toDate}`

  const reserved = await reserveNumber(service, toDate, customer)
  if (!(reserved.number > 0)) {
    return { error: reserved.note ?? 'Не вдалося взяти номер у журналі' }
  }

  // Позиції беремо з угоди, а не з наших рядків: саме їх бачить склад і
  // саме з ними працює 1С
  const rows = order.bitrix_deal_id
    ? (await bitrix<DealRow[]>('crm.deal.productrows.get', { id: order.bitrix_deal_id })) ?? []
    : []

  /*
   * Клієнт переїжджає разом із замовленням.
   *
   * Беремо контакт зі старої угоди, а не шукаємо наново: там він уже
   * правильний, і друге зіставлення за телефоном могло б завести дубль.
   */
  const previous = order.bitrix_deal_id
    ? await bitrix<{ CONTACT_ID?: string }>('crm.deal.get', { id: order.bitrix_deal_id })
    : null
  const contactId = Number(previous?.CONTACT_ID ?? 0) || null

  /*
   * Чим везуть — переїжджає разом із замовленням.
   *
   * Раніше спосіб доставки лишався в старому рядку: нова угода йшла без
   * `UF_SHIPPING`, а новий рядок — без `shipping`. Посилка на відділення,
   * перенесена на інший день, через це випадала з вкладки «Нова Пошта» і
   * ставала в чергу дня поруч із ящиками, які везе фургон: замовлення №2
   * на 17 грудня, відділення в Чернівцях. Адресу перечитуємо на випадок,
   * коли в старому рядку спосіб так і не проставився.
   */
  const kind = shippingOf(order.shipping as string | null, order.address as string | null)

  /*
   * Сет не перестає бути сетом від переїзду.
   *
   * Упізнаємо сет лише за назвою угоди — товару сету в каталозі Бітрікса
   * немає. А назва нової угоди писалась чистою: «Замовлення №71
   * (перенесено з 2026-12-25)». Через це перенесений сет випадав зі своєї
   * вкладки й ставав у загальну чергу дня — саме так замовлення №71 на
   * 24 грудня опинилось серед звичайних ящиків.
   *
   * Тож назву сету несемо в нову угоду, а разом із нею — домовлене в
   * розмові: що клієнт підтвердив і скільки сетів бере.
   */
  const setName = setProductOf(order.deal_title as string | null)
  const movedFrom = order.delivery_date
    ? `(перенесено з ${order.delivery_date})`
    : '(перенесено)'
  const title = [`Замовлення №${reserved.number}`, setName ? `- ${setName}` : '', movedFrom]
    .filter(Boolean).join(' ')

  const fields: Record<string, unknown> = {
    // Дата джерела буває порожня — тоді про неї просто мовчимо, а не
    // пишемо в назву угоди слово «null»
    TITLE: title,
    CATEGORY_ID,
    STAGE_ID: NEW_STAGE,
    ASSIGNED_BY_ID: ASSIGNED_BY,
    CURRENCY_ID: 'UAH',
    OPENED: 'Y',
    COMMENTS: [
      order.customer_comment, order.operator_comment,
      `Перенесено з ${order.delivery_date}, попередня угода #${order.bitrix_deal_id ?? '—'}`,
    ].filter(Boolean).join('\n'),
    ...(contactId ? { CONTACT_ID: contactId } : {}),
    [FIELD.boxNumber]: String(reserved.number),
    [FIELD.warehouse]: order.warehouse ? WAREHOUSE_ID[order.warehouse as string] ?? '' : '',
    [FIELD.deliveryDate]: `${toDate}T03:00:00+03:00`,
    [FIELD.deliverySlot]: await slotId(order.delivery_slot as string | null),
    [FIELD.address]: order.address ?? '',
    [FIELD.shipping]: kind === 'np' ? SHIPPING_NP : SHIPPING_DELIVERY,
    /*
     * Ключ: для сету — ручний, для решти — ключ переїзду.
     *
     * Обмін із 1С розв'язує лише `wc_order_…` і `МР-…`. Передзамовлення
     * на сет у 1С немає зовсім, тож із ключем переїзду нова угода
     * лишалась для неї невидимою, і перенесений сет не доїжджав до
     * комплектації, поки сторож не заведе йому ще одну угоду. Угода тут
     * і так народжується щойно — просто даємо їй той ключ, по якому 1С
     * заводить замовлення як нове.
     *
     * Решти не чіпаємо: звичайне замовлення в 1С уже є під своїм
     * ключем із сайту, і друге там ні до чого.
     */
    [FIELD.orderKey]: setName ? manualKey(toDate, reserved.number) : relocateKey,
  }

  /*
   * Якщо угода не створиться, номер треба повернути.
   *
   * Інакше в журналі лишиться зайнятий рядок із іменем, за яким немає
   * замовлення, — і наступне замовлення дістане номер на один більший,
   * ніж мало б, назавжди.
   */
  let dealId: number
  try {
    dealId = await addDealOnce(relocateKey, fields)

    if (rows.length) {
      await bitrix('crm.deal.productrows.set', {
        id: dealId,
        /* Міру несемо зі старої угоди: без неї Бітрікс поставить свою
           усталену «Штуку», і кілограми переїдуть штуками */
        rows: rows.map(r => ({
          ...(r.PRODUCT_ID ? { PRODUCT_ID: r.PRODUCT_ID } : {}),
          PRODUCT_NAME: r.PRODUCT_NAME,
          PRICE: r.PRICE,
          QUANTITY: r.QUANTITY,
          ...measureFor(r.MEASURE_NAME),
        })),
      })
    }
  } catch (e) {
    await releaseNumber(service, { number: reserved.number, date: toDate })
    return { error: `Угоду створити не вдалося: ${e instanceof Error ? e.message : e}` }
  }

  /*
   * Нове замовлення в Мерчанті.
   *
   * Поля переносимо ті, що описують саме замовлення. Усе, що описує його
   * шлях — огляд, бланк, скасування, накладна — починається з чистого
   * аркуша: це новий день і нова робота.
   */
    /*
     * Беремо рядок собі, якщо синхронізація встигла створити його першою.
     *
     * Угода народжується тут, а рядок замовлення — наступним викликом.
     * Між ними встигає пройти синхронізація, побачити нову угоду й
     * завести під неї своє замовлення. Рядок однаково наш: угоду ми й
     * створили. Тож не сперечаємось за нього, а дописуємо своє поверх.
     */
  const { data: created, error } = await service.from('orders').upsert({
    external_id: `BX-${dealId}`,
    platform: order.platform,
    bitrix_deal_id: dealId,
    order_date: new Date().toISOString().slice(0, 10),
    delivery_date: toDate,
    delivery_slot: order.delivery_slot,
    warehouse: order.warehouse,
    warehouse_pinned: order.warehouse_pinned,
    delivery_zone: order.delivery_zone,
    area: order.area,
    address: order.address,
    shipping: kind,
    customer_name: order.customer_name,
    customer_phone: order.customer_phone,
    customer_comment: order.customer_comment,
    operator_comment: order.operator_comment,
    items: order.items,
    total: order.total,
    commission: order.commission,
    weight: order.weight,
    status: stageName(NEW_STAGE) ?? 'В обробці',
    manual_number: reserved.number,
    number_source: 'sheet',
    /* Назву пишемо одразу: синхронізація підхопить її з угоди лише за
       кілька хвилин, а вкладка «Сети» читає саме це поле */
    deal_title: title,
    /* Домовлене з клієнтом переїжджає: сет уже підтверджений, і вдруге
       його обдзвонювати не треба */
    ...(setName
      ? { call_status: order.call_status, set_pieces: order.set_pieces }
      : {}),
    share_token: randomBytes(18).toString('base64url'),
  }, { onConflict: 'bitrix_deal_id' }).select('id').single()

  if (error || !created) {
    // Угода вже є, тож номер лишається за нею — інакше склад шукав би
    // ящик, якого немає в журналі. Але людина має дізнатись про розрив
    return {
      error: `Угоду створено (#${dealId}) з номером ${reserved.number}, `
        + `але замовлення в Мерчанті — ні: ${error?.message}`,
    }
  }

  // Позиції — копією, щоб бланк нового дня не залежав від старого запису
  const { data: lines } = await service
    .from('order_items').select('*').eq('order_id', orderId).eq('removed', false)

  if (lines?.length) {
    await service.from('order_items').insert(lines.map(l => {
      const { id: _id, order_id: _order, created_at: _c, updated_at: _u, ...rest } = l
      return { ...rest, order_id: created.id }
    }))
  }

  /*
   * Старе закриваємо.
   *
   * Воно лишається в системі — з ним пов'язані дзвінки, коментарі й історія,
   * і стирати їх означало б утратити те, через що замовлення й переносили.
   * Але воно більше нікуди не їде, і 1С його вдруге не забере.
   */
  const canceled = stageId('Скасовано')
  if (order.bitrix_deal_id && canceled) {
    await updateDealChecked(Number(order.bitrix_deal_id), {
      STAGE_ID: canceled,
      [FIELD.boxNumber]: '',
      COMMENTS: `${order.customer_comment ?? ''}\nПеренесено на ${toDate}, нова угода #${dealId}`.trim(),
    })
  }

  await service.from('orders').update({
    status: 'Скасовано',
    cancel_reason: RELOCATED_REASON,
    moved_to_order_id: created.id,
    manual_number: null,
    auto_done_at: new Date().toISOString(),
    auto_problem: null,
    updated_at: new Date().toISOString(),
  }).eq('id', orderId)

  /*
   * Картка старого дня має піти з роботи.
   *
   * Перенесення міняє рядок замовлення напряму, повз спільну дорогу
   * зміни статусу, — а саме вона прибирає картку скасованого. Тож картка
   * лишалась серед робочих: ящик, якого того дня не буде, стояв у черзі
   * складу нарівні з живими. У «Нових замовленнях» такі збирались
   * тижнями й витісняли звідти свіжі.
   */
  try {
    const { cardCanceled } = await import('@/lib/trello-cards')
    await cardCanceled(service, orderId)
  } catch (e) {
    console.error('trello relocate failed:', e instanceof Error ? e.message : e)
  }

  /*
   * Старий рядок лишається зайнятим — але вже не вільним для заповнення.
   *
   * Ящика з цим номером того дня не буде, однак віддавати число
   * наступному замовленню не можна: про «четвертий» уже говорили в чаті
   * складу, в дзвінку клієнтові й на бланку, і другий «четвертий» того
   * самого дня плутає саме там, де плутати найдорожче. У журналі й у
   * таблиці замість імені стане «перенесено на 23.10».
   */
  const freed = order.manual_number != null && order.delivery_date
    ? await blockMovedNumber(service, {
        number: Number(order.manual_number),
        date: order.delivery_date as string,
        toDate,
        orderId,
      })
    : true

  /*
   * Клієнт має почути це від нас.
   *
   * Він чекає сьогодні. Якщо не сказати, він чекатиме до вечора, а тоді
   * зателефонує — і розмова почнеться з образи.
   */
  try {
    const { notifyOnce, orderMovedText, ORDER_MOVED } = await import('@/lib/customer-notify')
    const from = order.delivery_date as string
    await notifyOnce(service, created.id as string, ORDER_MOVED,
      o => orderMovedText(o, from))
  } catch (e) {
    console.error('notify moved failed:', e instanceof Error ? e.message : e)
  }

  return {
    orderId: created.id as string,
    number: reserved.number,
    dealId,
    note: freed ? null
      : 'Старий рядок у журналі позначити не вдалося — перевірте вручну',
  }
}
