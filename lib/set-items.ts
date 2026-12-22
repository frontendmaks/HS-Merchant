/**
 * Позиція сету в замовленні — щоб складу було що збирати й пробивати.
 *
 * Сет приходить із сайту заявкою без жодної позиції: у Бітріксі це
 * угода «Передзамовлення <ім'я> - Різдвяний сет», і товару в ній немає
 * зовсім. Поки заявку обдзвонюють, це нікому не заважає — але щойно
 * оператор ставить її на комплектацію, у чат складу йде бланк, а в
 * бланку порожня таблиця: ні що брати, ні скільки, ні за чим шукати
 * сет у 1С.
 *
 * Тому перед бланком замовленню дописується один рядок — сам сет,
 * товаром із 1С. Кількість — та, про яку домовився оператор, ціна —
 * прайсова: у полі суми угоди здебільшого нуль, бо через API цю
 * воронку Бітрікс не рахує.
 *
 * Рядок наш, не сайтів: `source: 'manual'`. Синхронізація з Бітріксом
 * щоразу переписує позиції з угоди й видаляє свої — `source: 'site'`, —
 * а в угоді позицій немає, тож сайтовий рядок зникав би на першому ж
 * проході.
 */
import { createServiceClient } from '@/lib/supabase/service'
import { SET_CODE_1C, SET_PRICE, setPieces, setProductOf } from '@/lib/order-sets'

type Service = ReturnType<typeof createServiceClient>

/**
 * Дописує позицію сету, якщо її ще немає.
 *
 * Не сет або вже з позиціями — не робимо нічого: оператор міг зібрати
 * замовлення руками, і переписувати його зібране ми не маємо права.
 */
export async function ensureSetItem(
  service: Service,
  orderId: string,
): Promise<{ error?: string }> {
  const { data: order } = await service.from('orders')
    .select('deal_title, total, set_pieces').eq('id', orderId).maybeSingle()

  const product = setProductOf(order?.deal_title as string | null)
  if (!order || !product) return {}

  const { count } = await service.from('order_items')
    .select('id', { count: 'exact', head: true })
    .eq('order_id', orderId).eq('removed', false)
  if (count) return {}

  const code = SET_CODE_1C[product]
  /* Беремо картку саме з 1С: у каталозі є й заведена руками, але в неї
     немає коду, і пробити по ній сет на касі не вийде */
  const { data: found } = await service.from('products')
    .select('id, name, external_id, unit')
    .eq('code_1c', code).not('uid_1c', 'is', null).limit(1)

  const card = (found ?? [])[0] as
    { id: string; name: string | null; external_id: string | null; unit: string | null } | undefined

  if (!card) {
    return { error: `У каталозі немає «${product}» з кодом 1С ${code} — бланк пішов би без позиції` }
  }

  const pieces = setPieces(order as { total?: number | null; set_pieces?: number | null })
  const price = SET_PRICE[product] ?? 0

  const { error } = await service.from('order_items').insert({
    order_id: orderId,
    position: 0,
    source: 'manual',
    product_id: card.id,
    product_external_id: card.external_id,
    title: card.name || product,
    unit: card.unit || 'шт',
    unit_weight: 0,
    price_per_unit: price,
    ordered_qty: pieces,
    ordered_total: pieces * price,
    removed: false,
  })

  if (error) return { error: `Не вдалося дописати позицію сету: ${error.message}` }
  return {}
}
