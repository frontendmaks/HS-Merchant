/**
 * Свіжа угода для сету — щоб його побачила 1С.
 *
 * Обмін із 1С читає угоду за полем `UF_ORDER_KEY`. Ключ `BX-…` означає
 * для нього замовлення з сайту, яке в 1С уже має бути: він шукає його і,
 * не знайшовши, мовчки нічого не робить. Передзамовлення на сет у 1С не
 * існує зовсім — сайт його туди не передає, — тож сети не доїжджали до
 * комплектації жодного разу, хоч в угоді стояли і товар, і сума, і номер
 * ящика.
 *
 * Ключ `МР-дд.мм-<номер>` — наш, ручний: по ньому 1С заводить замовлення
 * як нове. Але самого ключа мало: 23 грудня п'ять угод отримали його й
 * лишились непоміченими. Обмін бере лише щойно створену угоду — тож
 * замовлення, яке йде на комплектацію, переїжджає на нову.
 *
 * Стара угода при цьому гаситься й міняє ключ: інакше синхронізація
 * знаходить її осиротілою і заводить із неї друге замовлення, яке
 * виринає в черзі обдзвону поряд із живими заявками.
 */
import { bitrix } from '@/lib/bitrix'
import { createServiceClient } from '@/lib/supabase/service'
import { FIELD, updateDealChecked } from '@/lib/bitrix-deal'
import { setPieces, setProductOf } from '@/lib/order-sets'
import { setCard, putSetRow } from '@/lib/set-items'
import { fetchAllRows } from '@/lib/supabase/fetch-all'

/**
 * Ключі, які обмін із 1С уміє розв'язати.
 *
 * `wc_order_…` — замовлення з сайту: воно в 1С уже є, бо сайт передає
 * його туди сам. `МР-…` — наше ручне: по ньому 1С заводить нове.
 * Решта — передзамовлення й угоди, заведені в самому Бітріксі: для 1С
 * їх не існує, скільки б у них не стояло товару й суми.
 */
const KNOWN_KEY = /^(wc_order_|МР-)/

/** Чи ця угода — передзамовлення: сет або будь-яке інше */
export const isPreorderDeal = (title: string | null | undefined): boolean =>
  setProductOf(title) != null || /^\s*передзамовлення/iu.test(title ?? '')

/** Чи 1С побачить цю угоду, чи їй потрібна свіжа */
export const needsFreshDeal = (key: string, title: string | null | undefined): boolean =>
  isPreorderDeal(title) && !KNOWN_KEY.test(key)

type Service = ReturnType<typeof createServiceClient>

/** «2026-12-24» → «24.12»: так дату пишуть у ключі ручного замовлення */
const shortDate = (date: string) => {
  const [, m, d] = date.split('-')
  return `${d}.${m}`
}

/** Ключ ручного замовлення — той, по якому 1С заводить нове */
export const manualKey = (date: string, number: number) =>
  `МР-${shortDate(date)}-${number}`

/** Поля, які переїжджають зі старої угоди на нову */
const CARRY = [
  'TITLE', 'CONTACT_ID', 'COMPANY_ID', 'ASSIGNED_BY_ID', 'COMMENTS',
  FIELD.warehouse, FIELD.deliveryDate, FIELD.deliverySlot, FIELD.address,
  FIELD.paymentType, FIELD.shipping, FIELD.deliveryCost,
  'UF_DEST_PERSONA', 'UF_DELIAVERY_PAYD',
] as const

export interface FreshDeal {
  /** Угода, в якій тепер живе замовлення */
  dealId: number
  /** Чи її щойно створено, чи замовлення вже стояло на ручній */
  created: boolean
}

/**
 * Переводить сет на свіжу угоду з ручним ключем.
 *
 * Нічого не робить, якщо замовлення не сет, якщо угоди ще немає або
 * якщо вона вже ручна: так повторний виклик не плодить угод.
 */
export async function freshDealForSet(
  service: Service, orderId: string,
): Promise<{ deal?: FreshDeal; error?: string }> {
  const { data } = await service.from('orders')
    .select('id, external_id, bitrix_deal_id, deal_title, manual_number, delivery_date, total, set_pieces')
    .eq('id', orderId).maybeSingle()

  const order = data as {
    external_id: string | null; bitrix_deal_id: number | null
    deal_title: string | null; manual_number: number | null
    delivery_date: string | null; total: number | null; set_pieces: number | null
  } | null

  if (!order || !isPreorderDeal(order.deal_title)) return {}
  const oldId = Number(order.bitrix_deal_id ?? 0)
  if (!oldId) return {}

  /* Без номера ящика ключа не скласти — лишаємо все як є, але не мовчки */
  if (order.manual_number == null || !order.delivery_date) {
    return { error: 'Сету ще не видано номер ящика — 1С такого замовлення не побачить' }
  }

  const old = await bitrix<Record<string, unknown>>('crm.deal.get', { ID: oldId })
  const oldKey = String(old?.[FIELD.orderKey] ?? '')

  /* 1С цю угоду вже бачить — друга тут тільки нашкодила б */
  if (!needsFreshDeal(oldKey, order.deal_title)) {
    return { deal: { dealId: oldId, created: false } }
  }

  const key = manualKey(order.delivery_date, order.manual_number)
  const fields: Record<string, unknown> = Object.fromEntries(
    CARRY.map(f => [f, old?.[f] ?? '']).filter(([, v]) => v !== '' && v != null),
  )
  fields.CATEGORY_ID = 1
  fields.STAGE_ID = 'C1:2'
  fields.TYPE_ID = 'SALE'
  fields.OPENED = 'Y'
  fields.CURRENCY_ID = 'UAH'
  fields[FIELD.boxNumber] = String(order.manual_number)
  fields[FIELD.orderKey] = key
  /* Порожня комісія — як у замовлень, які обмін бере */
  fields.UF_FEE = 0

  const dealId = Number(await bitrix<number>('crm.deal.add', {
    fields, params: { REGISTER_SONET_EVENT: 'N' },
  }))
  if (!dealId) return { error: 'Бітрікс не створив угоду для сету' }

  /*
   * Спершу товар, тоді переїзд замовлення.
   *
   * Угода без позицій — це нуль у сумі й порожнє місце там, де
   * комплектація шукає, що класти в ящик.
   */
  const product = setProductOf(order.deal_title)
  let carried: string | undefined
  if (product) {
    const { card, error } = await setCard(service, product)
    if (card) await putSetRow(dealId, card, setPieces(order))
    else carried = error
  } else {
    /* Не сет — переносимо те, що стояло в старій угоді */
    const rows = await bitrix<Record<string, unknown>[]>('crm.deal.productrows.get', { ID: oldId })
    if (rows?.length) {
      await bitrix('crm.deal.productrows.set', {
        id: dealId,
        rows: rows.map(r => ({
          PRODUCT_ID: r.PRODUCT_ID, PRODUCT_NAME: r.PRODUCT_NAME,
          PRICE: r.PRICE, QUANTITY: r.QUANTITY,
          MEASURE_CODE: r.MEASURE_CODE, MEASURE_NAME: r.MEASURE_NAME,
        })),
      })
    }
  }

  await service.from('orders')
    .update({ bitrix_deal_id: dealId, external_id: `BX-${dealId}`, bitrix_error: null })
    .eq('id', orderId)

  /*
   * Стару гасимо останньою: поки замовлення на неї дивиться, гасити
   * означало б показати оператору «Скасовано» на живому замовленні.
   */
  await updateDealChecked(oldId, {
    [FIELD.orderKey]: `${oldKey || `BX-${oldId}`}-stara`,
    STAGE_ID: 'C1:LOSE',
  })

  return { deal: { dealId, created: true }, error: carried }
}

/**
 * Сторож: передзамовлення, яке вже комплектується, а 1С його не бачить.
 *
 * Статус міняють не лише в Мерчанті: його приносить і синхронізація з
 * Бітрікса, коли стадію посунув менеджер. Такий переїзд проходить повз
 * зміну статусу — і замовлення лишається з ключем, якого обмін не
 * розв'язує. Тут воно знаходиться саме, без людини.
 */
export async function sweepPreorderDeals(
  service: Service, limit = 5,
): Promise<{ checked: number; needs: number; moved: number; errors: string[] }> {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })
  /*
   * Не лише «Комплектується».
   *
   * Склад посуває стадію далі сам, і замовлення, яке проскочило повз
   * сторожа, вже за кілька хвилин стоїть «Спаковано» — а там сторож
   * його більше не бачив. Саме так три сети на 24 грудня лишились із
   * ключем `BX-…`, якого обмін не розв'язує. Тож дивимось і на ті, що
   * вже спаковані: поки замовлення не поїхало, 1С ще має його взяти.
   */
  /*
   * Беремо всі, а не першу сотню.
   *
   * Напередодні Різдва в роботі стояло півтори сотні замовлень, і
   * сторож бачив лише сто. №98 Кузьмич Андрій лишився з ключем
   * `BX-…` саме тому: він стояв у тій півсотні, якої запит не брав.
   * Чим більший день, тим більше сліпої зони — тож зони немає зовсім.
   */
  const rows = await fetchAllRows<{
    id: string; deal_title: string | null; bitrix_deal_id: number; status: string
  }>(() => service.from('orders')
    .select('id, deal_title, bitrix_deal_id, status')
    .in('status', ['Комплектується', 'Спаковано'])
    .gte('delivery_date', today)
    .not('bitrix_deal_id', 'is', null)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .order('delivery_date') as any)
  const preorders = rows.filter(o => isPreorderDeal(o.deal_title))
  const out = { checked: preorders.length, needs: 0, moved: 0, errors: [] as string[] }

  /*
   * Ключі читаємо всі одразу, а ліміт лишаємо на роботу.
   *
   * Доти сторож брав перші п'ять замовлень і питав у Бітрікса ключ
   * кожного поодинці. Коли сетів стало шістдесят три, три з чужим
   * ключем у ту п'ятірку просто не потрапляли — і не потрапили б
   * ніколи, бо порядку в тій вибірці немає. Тепер одним списком
   * питаємо ключі всіх, а п'ятірка — це скільки угод заводимо за раз.
   */
  const keys = new Map<number, string>()
  for (let i = 0; i < preorders.length; i += 50) {
    const batch = preorders.slice(i, i + 50).map(o => o.bitrix_deal_id)
    const list = await bitrix<Record<string, unknown>[]>('crm.deal.list', {
      filter: { '@ID': batch }, select: ['ID', FIELD.orderKey], start: -1,
    })
    for (const d of list ?? []) keys.set(Number(d.ID), String(d[FIELD.orderKey] ?? ''))
  }

  const needy = preorders.filter(o =>
    needsFreshDeal(keys.get(o.bitrix_deal_id) ?? '', o.deal_title))
  out.needs = needy.length

  for (const o of needy.slice(0, limit)) {
    try {
      const { deal: fresh, error } = await freshDealForSet(service, o.id)
      if (error) out.errors.push(`${o.id}: ${error}`)
      if (fresh?.created) {
        /* Свіжа угода стає там, де замовлення вже стоїть: інакше
           спаковане повернулось би на крок назад у комплектацію */
        await updateDealChecked(fresh.dealId, {
          STAGE_ID: o.status === 'Спаковано' ? 'C1:FINAL_INVOICE' : 'C1:PREPAYMENT_INVOICE',
        })
        out.moved++
      }
    } catch (e) {
      out.errors.push(`${o.id}: ${e instanceof Error ? e.message : e}`)
    }
  }
  return out
}
