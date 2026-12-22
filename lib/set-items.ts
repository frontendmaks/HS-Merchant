/**
 * Сет як позиція — в угоді й у замовленні.
 *
 * Сет приходить із сайту заявкою без жодної позиції: у Бітріксі це
 * угода «Передзамовлення <ім'я> - Різдвяний сет», і товару в ній немає
 * зовсім. Звідси тягнеться все інше:
 *
 * · бланк на склад виходить із порожньою таблицею — ні що брати, ні
 *   скільки, ні за яким кодом пробивати;
 * · сума в угоді порожня, а на першій же нашій правці Бітрікс
 *   перераховує її з товарів, яких немає, і ставить нуль. Так сума
 *   зникла в шістдесяти чотирьох заявках, а разом із нею — єдиний
 *   слід того, скільки сетів замовили;
 * · 1С не бачить номенклатури, тож комплектації нема чого пробити.
 *
 * Лікується одним: угода дістає справжній рядок товару — той самий
 * сет із 1С, кількістю, про яку домовився оператор. Тоді Бітрікс сам
 * рахує суму, синхронізація сама приносить позицію в замовлення, а
 * склад бачить її в бланку з кодом 1С.
 *
 * Запис OPPORTUNITY тут не працює: Бітрікс відповідає «готово» й лишає
 * старе число. Рахує він лише з рядків товарів — тому їх і пишемо.
 */
import { bitrix } from '@/lib/bitrix'
import { createServiceClient } from '@/lib/supabase/service'
import { SET_CODE_1C, SET_PRICE, setPieces, setProductOf } from '@/lib/order-sets'

type Service = ReturnType<typeof createServiceClient>

export interface SetCard {
  /** Наш товар із каталогу — той, що прийшов з 1С */
  id: string
  name: string
  external_id: string | null
  unit: string
  /** Номер того самого товару в каталозі Бітрікса */
  bitrixId: number
  price: number
}

/**
 * Картка сету — наша й бітріксова, зведені кодом 1С.
 *
 * У каталозі «Різдвяний сет» не один: є заведений руками для сайту й є
 * той, що приїхав номенклатурою. Беремо другий — лише в нього є код,
 * за яким сет пробивають. У Бітріксі той самий товар упізнаємо за
 * XML_ID: туди 1С кладе свій uid.
 */
export async function setCard(
  service: Service, product: string,
): Promise<{ card?: SetCard; error?: string }> {
  const code = SET_CODE_1C[product]
  if (!code) return { error: `«${product}» не є сетом` }

  const { data: found } = await service.from('products')
    .select('id, name, external_id, unit, uid_1c')
    .eq('code_1c', code).not('uid_1c', 'is', null).limit(1)

  const ours = (found ?? [])[0] as {
    id: string; name: string | null; external_id: string | null
    unit: string | null; uid_1c: string | null
  } | undefined

  if (!ours) return { error: `У каталозі немає «${product}» з кодом 1С ${code}` }

  const list = await bitrix<{ ID: string | number }[]>('crm.product.list', {
    filter: { XML_ID: ours.uid_1c }, select: ['ID'],
  }).catch(() => null)

  const bitrixId = Number(list?.[0]?.ID ?? 0)
  if (!bitrixId) return { error: `У каталозі Бітрікса немає «${product}» (XML_ID ${ours.uid_1c})` }

  return {
    card: {
      id: ours.id, name: ours.name || product, external_id: ours.external_id,
      unit: ours.unit || 'шт', bitrixId, price: SET_PRICE[product] ?? 0,
    },
  }
}

/**
 * Ставить в угоду рівно один рядок — сет у домовленій кількості.
 *
 * Разом із ним знімаємо ручний режим суми: доти Бітрікс тримав у полі
 * нуль, поставлений ним же, і жодні товари його не зрушували.
 */
export async function putSetRow(
  dealId: number, card: SetCard, pieces: number,
): Promise<void> {
  await bitrix('crm.deal.productrows.set', {
    id: dealId,
    rows: [{ PRODUCT_ID: card.bitrixId, PRICE: card.price, QUANTITY: pieces }],
  })
  await bitrix('crm.deal.update', {
    id: dealId, fields: { IS_MANUAL_OPPORTUNITY: 'N' },
  })
}

/** Заявка на сет — із назви угоди, суми й домовленої кількості */
type SetRow = {
  deal_title?: string | null
  total?: number | null
  set_pieces?: number | null
  bitrix_deal_id?: number | null
}

/**
 * Кількість сетів — в угоду, а звідти в суму.
 *
 * Викликається звідусіль, де кількість стає відомою: підтвердження
 * дзвінка, правка «скільки сетів», відправка на комплектацію.
 */
export async function pushSetToDeal(
  service: Service, order: SetRow, pieces: number,
): Promise<{ card?: SetCard; error?: string }> {
  const product = setProductOf(order.deal_title)
  if (!product) return { error: 'Це замовлення не є заявкою на сет' }

  const { card, error } = await setCard(service, product)
  if (!card) return { error }

  if (order.bitrix_deal_id) {
    try {
      await putSetRow(Number(order.bitrix_deal_id), card, pieces)
    } catch (e) {
      return { card, error: `Бітрікс не прийняв позицію: ${e instanceof Error ? e.message : e}` }
    }
  }
  return { card }
}

/**
 * Позиція сету в самому замовленні — щоб бланк не був порожнім.
 *
 * Бланк читає позиції замовлення, а не угоду, тож поки рядка немає,
 * друкується аркуш із порожньою таблицею й «Разом 0 ₴» — саме таким
 * вийшов бланк BX-205956. Синхронізація принесла б рядок з угоди, але
 * аж наступним проходом, а бланк потрібен тієї ж миті.
 *
 * Рядок пишеться сайтовим (`source: 'site'`), якщо позиція стала і в
 * угоді: наступна синхронізація замінить його тим самим рядком з
 * Бітрікса, а не додасть другий. Коли ж угода позиції не прийняла,
 * пишемо своїм (`manual`) — такі синхронізація не чіпає, і бланк не
 * спорожніє на першому ж проході.
 *
 * Зібраного руками не чіпаємо: якщо в замовленні вже є інші позиції,
 * його складав оператор, і переписувати складене ми не маємо права.
 */
export async function writeSetItem(
  service: Service,
  orderId: string,
  card: SetCard,
  pieces: number,
  inDeal: boolean,
): Promise<{ error?: string }> {
  const { data: items } = await service.from('order_items')
    .select('id, title, ordered_qty')
    .eq('order_id', orderId).eq('removed', false)

  const rows = (items ?? []) as { id: string; title: string | null; ordered_qty: number }[]
  const mine = rows.filter(i => setProductOf(i.title))

  /* Замовлення збирали руками — там своє, і воно головніше */
  if (rows.length && rows.length !== mine.length) return {}

  const line = {
    source: inDeal ? 'site' : 'manual',
    product_id: card.id,
    product_external_id: card.external_id,
    title: card.name,
    unit: card.unit,
    unit_weight: 0,
    price_per_unit: card.price,
    ordered_qty: pieces,
    ordered_total: pieces * card.price,
    removed: false,
  }

  /* Кількість могли щойно виправити — рядок має показувати домовлене */
  const { error } = mine.length === 1
    ? await service.from('order_items').update(line).eq('id', mine[0].id)
    : mine.length
      ? await service.from('order_items').delete().in('id', mine.map(i => i.id))
        .then(() => service.from('order_items').insert({ order_id: orderId, position: 0, ...line }))
      : await service.from('order_items').insert({ order_id: orderId, position: 0, ...line })

  return error ? { error: `Не вдалося записати позицію сету: ${error.message}` } : {}
}

/**
 * Позиція сету — і в угоді, і в замовленні.
 *
 * Одна дія на всі місця, де сет стає відомим: підтвердження дзвінка,
 * правка кількості, відправка на комплектацію. Звідси рядок іде в
 * угоду (для 1С і суми) і в замовлення (для бланка).
 */
export async function ensureSetItem(
  service: Service,
  orderId: string,
  known?: { pieces?: number },
): Promise<{ error?: string }> {
  const { data: order } = await service.from('orders')
    .select('deal_title, total, set_pieces, bitrix_deal_id').eq('id', orderId).maybeSingle()

  const row = (order ?? {}) as SetRow
  if (!order || !setProductOf(row.deal_title)) return {}

  const pieces = known?.pieces ?? setPieces(row)
  const { card, error } = await pushSetToDeal(service, row, pieces)
  if (!card) return { error: `${error} — бланк лишився б без позиції` }
  if (error) console.error('set row to deal failed:', error)

  return writeSetItem(service, orderId, card, pieces, !error)
}
