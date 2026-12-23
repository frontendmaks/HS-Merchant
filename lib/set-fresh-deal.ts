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

  if (!order || !setProductOf(order.deal_title)) return {}
  const oldId = Number(order.bitrix_deal_id ?? 0)
  if (!oldId) return {}

  /* Без номера ящика ключа не скласти — лишаємо все як є, але не мовчки */
  if (order.manual_number == null || !order.delivery_date) {
    return { error: 'Сету ще не видано номер ящика — 1С такого замовлення не побачить' }
  }

  const old = await bitrix<Record<string, unknown>>('crm.deal.get', { ID: oldId })
  const oldKey = String(old?.[FIELD.orderKey] ?? '')

  /* Угода вже ручна: 1С її бачить, друга тут тільки нашкодила б */
  if (oldKey.startsWith('МР-')) return { deal: { dealId: oldId, created: false } }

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
  const product = setProductOf(order.deal_title) as string
  const { card, error: cardError } = await setCard(service, product)
  if (card) {
    await putSetRow(dealId, card, setPieces(order))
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

  return { deal: { dealId, created: true }, error: card ? undefined : cardError }
}
