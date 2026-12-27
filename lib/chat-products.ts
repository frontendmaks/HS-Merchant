/**
 * Товар, про який питають у чаті маркетплейсу.
 *
 * Покупець відкриває картку товару й пише звідти — майданчик кладе в
 * розмову службове повідомлення зі своїм номером товару. Ми його
 * показували як є: «Питання щодо товару (Prom №3279804304)». За таким
 * номером оператор не знаходив нічого: ні в нас, ні пошуком по артикулу.
 * І виходило, що на питання «скільки днів дозрівання стейків» доводилось
 * відповідати питанням «а які саме стейки?».
 *
 * Номер майданчика веде до нашого товару: у Prom в кожному товарі лежить
 * наш `external_id`, у Rozetka зв'язок уже є в таблиці вивантаження. Далі
 * — назва, ціна, залишок і посилання на картку на сайті.
 */
import { createServiceClient } from '@/lib/supabase/service'
import { promProduct } from '@/lib/prom-api'
import { DEFAULTS } from '@/lib/settings'

type Service = ReturnType<typeof createServiceClient>

/** Те, що оператор має побачити замість голого номера */
export interface ChatProduct {
  /** Номер товару на майданчику — ключ, за яким знаходимо картку в розмові */
  itemId: string
  name: string
  /** Наш номер товару; без нього посилання на сайт не скласти */
  externalId: string | null
  price: number | null
  stock: number | null
  /** Чи товар узагалі виставлений у нас */
  active: boolean
  /** Картка товару на сайті */
  href: string | null
}

/**
 * «↪ Питання щодо товару (Prom №3279804304)» → 3279804304.
 *
 * Саме з початку рядка: номер усередині написаного покупцем — це його
 * слова, а не картка майданчика.
 */
export const promProductRef = (body: string): string | null =>
  body.match(/^↪ Питання щодо товару \(Prom №(\d+)\)/)?.[1] ?? null

/** Посилання на картку товару на сайті — те саме, що в списку товарів */
export const siteProductUrl = (externalId: string | null): string | null =>
  externalId ? `${DEFAULTS.site_url}/?p=${externalId}` : null

/**
 * Наш товар за його `external_id` — назва, ціна, залишок.
 *
 * Назва з нашого каталогу, а не з майданчика: на майданчику вона з вагою
 * й лапками іншого крою, а оператор звіряє з тим, що бачить у товарах.
 */
async function ours(service: Service, externalIds: string[]) {
  if (!externalIds.length) return new Map<string, Record<string, unknown>>()
  const { data } = await service.from('products')
    .select('external_id, name, price, stock, status')
    .in('external_id', externalIds)
  return new Map((data ?? []).map(p =>
    [String(p.external_id), p as Record<string, unknown>]))
}

/**
 * Номери товарів Prom → картки.
 *
 * Відповідь майданчика лишається в себе: номер товару не міняється, а
 * питати Prom на кожне відкриття розмови означало б чекати секунду там,
 * де нічого не змінилось.
 */
export async function promChatProducts(
  service: Service, itemIds: string[],
): Promise<Map<string, ChatProduct>> {
  const out = new Map<string, ChatProduct>()
  const wanted = [...new Set(itemIds)].filter(Boolean)
  if (!wanted.length) return out

  const { data: cached } = await service.from('chat_product_refs')
    .select('item_id, external_id, name')
    .eq('channel', 'prom').in('item_id', wanted)

  const known = new Map((cached ?? []).map(r =>
    [String(r.item_id), r as { external_id: string | null; name: string | null }]))

  for (const id of wanted) {
    if (known.has(id)) continue
    /*
     * Запит на майданчик — лише за тим, чого ще не знаємо, і мовчки на
     * невдачу: розмова має відкритись і тоді, коли Prom не відповів.
     */
    try {
      const p = await promProduct(Number(id))
      const row = {
        external_id: p?.external_id ? String(p.external_id) : null,
        name: p?.name ?? null,
      }
      known.set(id, row)
      await service.from('chat_product_refs')
        .upsert({ channel: 'prom', item_id: id, ...row, checked_at: new Date().toISOString() },
          { onConflict: 'channel,item_id' })
    } catch { /* номер лишиться голим, як і був */ }
  }

  const mine = await ours(service,
    [...known.values()].map(r => r.external_id).filter((v): v is string => !!v))

  for (const [id, row] of known) {
    const p = row.external_id ? mine.get(row.external_id) : undefined
    out.set(id, {
      itemId: id,
      name: (p?.name as string) ?? row.name ?? `Товар Prom №${id}`,
      externalId: row.external_id,
      price: p?.price != null ? Number(p.price) : null,
      stock: p?.stock != null ? Number(p.stock) : null,
      active: p?.status === 'active',
      href: siteProductUrl(row.external_id),
    })
  }
  return out
}

/**
 * Товар розмови Rozetka — без жодного запиту на майданчик.
 *
 * Rozetka називає товар у самій розмові, а зв'язок її номера з нашим
 * товаром уже лежить у таблиці вивантаження.
 */
export async function rozetkaChatProduct(
  service: Service, itemId: string | number | null | undefined,
): Promise<ChatProduct | null> {
  if (!itemId) return null
  const { data: item } = await service.from('rozetka_items')
    .select('item_id, offer_id, product_id').eq('item_id', Number(itemId)).maybeSingle()
  if (!item) return null

  const { data: p } = await service.from('products')
    .select('external_id, name, price, stock, status')
    .eq('id', item.product_id as string).maybeSingle()

  const externalId = (p?.external_id as string) ?? (item.offer_id as string) ?? null
  return {
    itemId: String(itemId),
    name: (p?.name as string) ?? `Товар Rozetka №${itemId}`,
    externalId,
    price: p?.price != null ? Number(p.price) : null,
    stock: p?.stock != null ? Number(p.stock) : null,
    active: p?.status === 'active',
    href: siteProductUrl(externalId),
  }
}
