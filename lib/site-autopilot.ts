import { acquireLease } from '@/lib/job-lease'
/**
 * Самостійне опрацювання замовлень із сайту й телефону.
 *
 * Сайт складає замовлення сам, але готовим до складу воно від цього не стає:
 * номера з журналу в ньому немає, а склад підставлений тим, що вибрав
 * покупець, — і це не завжди той склад, звідки реально поїде. Робимо те, що
 * доти робив оператор руками: беремо номер, звіряємо адресу із зонами,
 * перевіряємо, що в замовленні є все потрібне.
 *
 * Телефонні проходять той самий огляд. Номер і склад у них уже є — їх
 * назвала людина, — але адресу варто звірити із зонами, а комплектність
 * перевірити так само: помилитись, набираючи зі слів клієнта, легше, ніж
 * заповнюючи форму.
 *
 * Далі не чіпаємо. Бланк піде у свій час — коли замовлення поставлять на
 * комплектацію, не раніше: доти його ще можуть скасувати чи переписати.
 */
import { createServiceClient } from '@/lib/supabase/service'
import { resolveAddress, GeocoderUnavailable, areaFromDisplay } from '@/lib/delivery-zones'
import { reserveNumber, linkNumber, repairSheetRows } from '@/lib/manual-register'
import { bitrix } from '@/lib/bitrix'
import { broadcastOrderChange } from '@/lib/order-broadcast'
import { CLOSED_STAGES, stageId } from '@/lib/bitrix-stages'
import { NOT_HELD_SET_FILTER, isSetOrder } from '@/lib/order-sets'
import { SLOT_FIELD, slotId, slotLabel, normalizeSlot } from '@/lib/bitrix-slots'
import { isPickup, PICKUP_WAREHOUSE } from '@/lib/order-pickup'

type Service = ReturnType<typeof createServiceClient>

const FIELD = {
  boxNumber: 'UF_CRM_1607510002583',
  warehouse: 'UF_BILL_ADRESS_LIST',
} as const

import { WAREHOUSE_ID, updateDealChecked, measureFor } from '@/lib/bitrix-deal'

interface Row {
  id: string
  external_id: string | null
  bitrix_deal_id: number | null
  /** Назва угоди — за нею впізнаємо заявку на сет */
  deal_title: string | null
  customer_name: string | null
  customer_phone: string | null
  address: string | null
  warehouse: string | null
  delivery_zone: string | null
  warehouse_pinned: boolean | null
  delivery_date: string | null
  delivery_slot: string | null
  manual_number: number | null
  number_source: string | null
  status: string | null
  platform: string | null
  chat_sent_at: string | null
  total: number | null
  created_at: string | null
  /** День самого замовлення; `created_at` — це лише час нашого імпорту */
  order_date: string | null
  /** Оператор сказав, що це не дубль, — більше не шукаємо близнюка */
  twin_ok: boolean | null
}

export interface AutopilotResult {
  looked: number
  numbered: number
  rezoned: number
  problems: number
  /** Скільки других примірників зупинено, не давши їм номера */
  twins: number
  /** Скільки порожніх замовлень добрано позиціями з сайту */
  refilled?: number
  /** Замовлення, відкладені через мовчання геокодера */
  postponed: number
  /** Скільки карток одразу поїхало на дошку */
  carded?: number
  /** Скільки замовлень дописано в аркуш складу заднім числом */
  resheeted?: number
  error?: string
}

/**
 * Чого бракує, щоб замовлення поїхало.
 *
 * Перевіряємо те, без чого його не зібрати й не привезти. Нічого не
 * вигадуємо: якщо телефону немає, то немає — хай це побачить людина.
 */
function missingFields(order: Row, items: number): string[] {
  const missing: string[] = []
  if (!order.customer_name?.trim()) missing.push('ПІБ')
  if (!order.customer_phone?.trim()) missing.push('телефон')
  if (!order.address?.trim()) missing.push('адреса')
  if (!order.delivery_date) missing.push('дата доставки')
  if (!order.delivery_slot) missing.push('період доставки')
  if (!items) missing.push('товари')
  return missing
}

/** Самі цифри номера: «+38 (067) 335-71-55» і «380673357155» — одне й те саме */
const digits = (phone: string | null | undefined) => (phone ?? '').replace(/\D/g, '').slice(-9)

/** Причина, за якою закривається доведений дубль. Не відмова клієнта. */
export const DUPLICATE_REASON = 'дубль замовлення'

/** Скільки часу між двома однаковими замовленнями ще означає подвійне натискання */
const TWIN_MINUTES = 30

/**
 * Чи це другий примірник уже наявного замовлення.
 *
 * Сайт уміє покласти ту саму форму двічі: угоди #200886 і #200887
 * народились з різницею в двісті мілісекунд — той самий телефон, та сама
 * адреса, та сама сума, той самий період. Для складу це два ящики
 * замість одного, і хтось із двох клієнтів свого замовлення не отримає.
 *
 * Збігом вважаємо телефон, день і період доставки, день самого
 * замовлення й суму до копійки протягом півгодини. Телефон порівнюємо
 * самими цифрами, бо сайт і Бітрікс пишуть його по-різному. Повторне
 * замовлення того самого дня — річ звичайна, але не на ту саму копійку,
 * не в той самий період і не за півгодини.
 *
 * Нульова сума збігом не вважається: порожнє замовлення — це те, чиї
 * позиції ще не приїхали, і таких за один завіз буває кілька підряд.
 * День самого замовлення теж звіряємо, бо наш `created_at` — це час
 * імпорту: під час разового перезавантаження історії сотні чужих одна
 * одній угод лягли в базу з різницею в секунди.
 *
 * За два місяці правило знайшло п'ять таких пар — приблизно одну на
 * півтора тижня.
 *
 * Старший примірник лишається робочим, молодший зупиняємо: номера не
 * беремо, на дошку не відправляємо, у чат складу нічого не йде, бо
 * статус не міняється. Скасовувати угоду самі не беремось — замовлення
 * чуже, і останнє слово за оператором.
 */
async function twinOf(service: Service, order: Row): Promise<Row | null> {
  /*
   * Слово оператора головніше за збіг.
   *
   * Одна клієнтка замовила два однакові сети на дві адреси — для
   * правила це близнюк, для життя два замовлення. Коли людина
   * подивилась і сказала «обидва везуть», більше не питаємо: інакше
   * кожен прохід знову відбирав би в замовлення номер.
   */
  if (order.twin_ok) return null

  const phone = digits(order.customer_phone)
  if (!phone || !order.delivery_date || !order.created_at) return null
  if (!order.total || Number(order.total) <= 0) return null

  const { data } = await service
    .from('orders')
    .select('id, external_id, manual_number, customer_phone, total, created_at, delivery_slot, bitrix_deal_id')
    .in('platform', ['site', 'manual'])
    .eq('delivery_date', order.delivery_date)
    .eq('order_date', order.order_date)
    .neq('id', order.id)
    .neq('status', 'Скасовано')
    .lt('created_at', order.created_at)

  const window = TWIN_MINUTES * 60_000
  const mine = new Date(order.created_at).getTime()

  const twin = (data ?? []).find(o =>
    digits(o.customer_phone as string | null) === phone
    && (o.delivery_slot ?? '') === (order.delivery_slot ?? '')
    && Math.abs(Number(o.total ?? -1) - Number(order.total)) < 0.01
    && mine - new Date(o.created_at as string).getTime() < window)

  return (twin as Row | undefined) ?? null
}

/**
 * Замовлення, яке не доїхало до Бітрікса, заводимо ще раз.
 *
 * Телефонне замовлення вирушає в CRM один раз — тієї миті, коли його
 * прийняли. Якщо Бітрікс у ту секунду відповів помилкою (а він відповідає:
 * «crm.deal.add: SQL query error!» на замовленні МР-02.11-1), другої
 * спроби не було ніколи. Правка замовлення теж не рятувала: вона шле
 * зміни в угоду, якої немає. Замовлення лишалось жити лише в Мерчанті —
 * і дізнавались про це з того, що воно не з'явилось у складу.
 *
 * Беремо тільки свої, телефонні: угода для них наша й має бути. Чуже
 * замовлення з сайту без угоди — це угода, яку хтось свідомо видалив, і
 * відроджувати її не нам.
 */
export async function retryStranded(
  service: Service,
  { limit = 15 }: { limit?: number } = {},
): Promise<{ tried: number; pushed: number; problems: string[] }> {
  const out = { tried: 0, pushed: 0, problems: [] as string[] }

  // Тиждень — межа розумного: старше вже розбирали руками
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString()

  const { data } = await service
    .from('orders')
    .select('id, external_id')
    .eq('platform', 'manual')
    .is('bitrix_deal_id', null)
    .gte('created_at', since)
    .not('status', 'in', `(${CLOSED_STAGES.map(s => `"${s}"`).join(',')})`)
    .limit(limit)

  for (const order of data ?? []) {
    out.tried++
    const { pushOrderToBitrix } = await import('@/lib/bitrix-deal')
    const res = await pushOrderToBitrix(service, order.id as string)
    if ('dealId' in res) out.pushed++
    else out.problems.push(`${order.external_id}: ${res.error}`)
  }

  return out
}

/**
 * Дістає позиції з WooCommerce і кладе їх у замовлення та в угоду.
 *
 * Повертає, скільки рядків удалося покласти, або 0 — тоді все лишається
 * як було, з видимою позначкою «бракує: товари».
 */
async function fillFromSite(service: Service, order: Row): Promise<number> {
  try {
    const { wcConfigured, wcOrderByKey, wcLines } = await import('@/lib/wc-order')
    if (!wcConfigured()) return 0

    const deal = await bitrix<Record<string, unknown>>('crm.deal.get', { ID: order.bitrix_deal_id })
    const key = String(deal?.['UF_ORDER_KEY'] ?? '')
    if (!key.startsWith('wc_order_')) return 0

    const wc = await wcOrderByKey(key)
    const lines = wc ? wcLines(wc) : []
    if (!lines.length) return 0

    /* Товар шукаємо за номером на сайті — це наш `external_id`; артикул
       лишається запасним ключем для тих, у кого номер не збігся */
    const ids = lines.flatMap(l => [l.variationId, l.productId])
      .filter(Boolean).map(String)
    const skus = lines.map(l => l.sku ?? '').filter(Boolean)
    const { data: products } = await service
      .from('products').select('id, external_id, sku, uid_1c, attributes')
      .or(`external_id.in.(${ids.join(',') || 'null'}),sku.in.(${skus.join(',') || 'null'})`)

    const byExt = new Map((products ?? []).map(p => [String(p.external_id), p]))
    const bySku = new Map((products ?? []).map(p => [String(p.sku), p]))

    /*
     * Артикул у рядку — те, за чим позицію впізнає 1С.
     *
     * Без нього рядок доходить до накладної самою назвою, і 1С лишає
     * порожнє поле — рівно та біда, через яку кур'єр їздив двічі. Тож
     * тягнемо той самий ланцюжок, що й для телефонних: наш товар →
     * код 1С → товар у Бітріксі.
     */
    const { productIds } = await import('@/lib/bitrix-deal')
    const uids = (products ?? []).map(p => p.uid_1c as string | null).filter(Boolean) as string[]
    const bitrixByUid = await productIds(service, [...new Set(uids)])
    const bitrixIdOf = (p?: { uid_1c?: string | null }) =>
      p?.uid_1c ? bitrixByUid.get(p.uid_1c) ?? null : null

    /* Спершу варіація, тоді базовий товар, наостанок артикул */
    const pick = (l: { variationId: number | null; productId: number | null; sku: string | null }) =>
      byExt.get(String(l.variationId)) ?? byExt.get(String(l.productId))
        ?? (l.sku ? bySku.get(l.sku) : undefined)

    /*
     * Одиницю питаємо в каталогу.
     *
     * Писати всюди «шт» означало показати «20.3 шт» філе там, де
     * клієнтка просила 20.3 кг: склад збере не те, а в угоді ця сама
     * штука закріпиться й при наступному збереженні.
     */
    const unitOf = (p?: { attributes?: unknown }) => {
      const a = (p?.attributes as Record<string, string> | undefined)?.['Одиниця']
        ?.trim().toLowerCase()
      return a === 'кг' || a === 'л' ? 'кг' : 'шт'
    }

    /* Скільки важить одна штука — щоб рядок можна було перемкнути в
       штуки: клієнт на телефоні рахує штуками, а не грамами. Саме вага
       штуки, а не «Мін»: «Мін» — це найменша порція замовлення, і для
       сардельок це 0.4 кг при вазі штуки 0.11 */
    const packOf = (p?: { attributes?: unknown }) => {
      if (unitOf(p) !== 'кг') return 0
      const piece = parseFloat(
        (p?.attributes as Record<string, string> | undefined)?.['Вага шт'] ?? '')
      return Number.isFinite(piece) && piece > 0 ? piece : 0
    }

    await service.rpc('replace_order_items', {
      p_order_id: order.id,
      p_source: 'site',
      p_rows: lines.map((l, i) => {
        const p = pick(l)
        return {
          position: i,
          title: l.name,
          bitrix_product_id: bitrixIdOf(p),
          product_id: p?.id ?? null,
          unit: unitOf(p),
          unit_weight: packOf(p),
          price_per_unit: l.price,
          ordered_qty: l.quantity,
          ordered_total: Math.round(l.price * l.quantity * 100) / 100,
        }
      }),
    })

    const total = lines.reduce((sum, l) => sum + l.price * l.quantity, 0)
    await service.from('orders')
      .update({ total: Math.round(total * 100) / 100 }).eq('id', order.id)

    /* Угода теж має їх отримати — саме з неї читає 1С */
    await bitrix('crm.deal.productrows.set', {
      id: order.bitrix_deal_id,
      rows: lines.map(l => {
        const id = bitrixIdOf(pick(l))
        return {
          ...(id ? { PRODUCT_ID: id } : {}),
          PRODUCT_NAME: l.name, PRICE: l.price, QUANTITY: l.quantity,
          ...measureFor(unitOf(pick(l))),
        }
      }),
    })

    return lines.length
  } catch {
    // Сайт мовчить — замовлення лишається з видимою позначкою «бракує товари»
    return 0
  }
}

/**
 * Бланки, які не дійшли до складу.
 *
 * Бланк іде в чат тієї миті, коли замовлення стає на комплектацію. Якщо
 * саме тоді Бітрікс відповів помилкою — а він сьогодні відповідає на
 * тому, що насправді проходить, — статус лишався, а бланк не йшов, і
 * ніщо його не доганяло. Замовлення №69 за 30 жовтня простояло так:
 * у CRM комплектується, склад про нього не знає.
 *
 * Тому доганяємо: замовлення в роботі, якому бланк не надсилали.
 */
export async function sendMissingSheets(
  service: Service,
  { limit = 5 }: { limit?: number } = {},
): Promise<{ sent: number; problems: string[] }> {
  const out = { sent: 0, problems: [] as string[] }
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })

  const { data } = await service
    .from('orders')
    .select('id, external_id')
    .in('platform', ['site', 'manual'])
    .in('status', ['Комплектується', 'Спаковано'])
    .is('chat_sent_at', null)
    .gte('delivery_date', today)
    .limit(limit)

  for (const order of data ?? []) {
    const { sendOrderSheet } = await import('@/lib/bitrix-chat')
    const res = await sendOrderSheet(service, order.id as string)
    if ('ok' in res) out.sent++
    else out.problems.push(`${order.external_id}: ${res.error}`)
  }

  return out
}

/**
 * Чи це той самий кошик, покладений двічі.
 *
 * Збіг телефону, дня, періоду й суми робить дубль вірогідним, але не
 * доведеним: родина може замовити двічі поспіль на ту саму копійку. Тому
 * перед тим, як самим щось скасовувати, питаємо першоджерело — сайт.
 *
 * WooCommerce рахує для кожного замовлення відбиток кошика. Один відбиток
 * у двох замовлень означає, що кошик був один, а натискань — два: інакше
 * ці числа не збігаються. Це вже не здогад, а факт із того самого місця,
 * де замовлення й народилось.
 *
 * Коли сайт мовчить або відбитка немає, нічого не доводимо й нічого не
 * чіпаємо: краще лишити оператору помітку, ніж скасувати замовлення,
 * якого ми не роздивились.
 */
async function sameCart(a: Row, b: Row): Promise<boolean> {
  const left = Number(a.bitrix_deal_id ?? 0)
  const right = Number(b.bitrix_deal_id ?? 0)
  if (!left || !right) return false

  try {
    const { wcCartHashes } = await import('@/lib/wc-order')
    const hashes = await wcCartHashes([left, right])
    const one = hashes.get(left)
    const two = hashes.get(right)
    return !!one && one === two
  } catch (e) {
    console.error('cart hash check failed:', e instanceof Error ? e.message : e)
    return false
  }
}

export async function autoProcessSiteOrders(...args: Parameters<typeof autoProcessSiteOrdersUnlocked>) {
  const release = await acquireLease('autoProcessSiteOrders', 600)
  if (!release) return { looked: 0, numbered: 0, rezoned: 0, problems: 0, postponed: 0, twins: 0 }
  try { return await autoProcessSiteOrdersUnlocked(...args) } finally { await release() }
}

async function autoProcessSiteOrdersUnlocked(
  service: Service,
  { limit = 50, orderIds }: { limit?: number; orderIds?: string[] } = {},
): Promise<AutopilotResult> {
  const result: AutopilotResult = {
    looked: 0, numbered: 0, rezoned: 0, problems: 0, postponed: 0, twins: 0,
  }
  // Одне сповіщення наприкінці — див. те саме міркування в синхронізації
  let touched: string | null = null
  /** Що пройшло огляд без хиб — їхні картки можна рушати на дошці */
  const reviewed: string[] = []

  try {
    /**
     * Закриті відсіюємо запитом, а не після нього.
     *
     * Доти вони лишались у вибірці, фільтрувались уже в пам'яті — і порція
     * виходила порожньою, бо на початку черги стояли саме вони. Черга
     * заблокувалась намертво: нові замовлення не оглядались місяцями, бо
     * попереду вічно стояв десяток скасованих.
     */
    /**
     * Оглядаємо те, що ще поїде.
     *
     * Замовлення позавчорашнє вже або привезли, або ні — перевіряти в ньому
     * зону доставки запізно, а черга від таких тільки довшає. Вікно — від
     * учора: сьогоднішні везуть, учорашні ще можуть переноситись.
     */
    const horizon = new Date(Date.now() - 36 * 3600_000).toISOString().slice(0, 10)

    let query = service
      .from('orders')
      .select('id, external_id, bitrix_deal_id, deal_title, customer_name, customer_phone, address, warehouse, warehouse_pinned, delivery_zone, delivery_date, delivery_slot, manual_number, number_source, status, total, created_at, order_date, platform, chat_sent_at, twin_ok')
      .in('platform', ['site', 'manual'])
      .is('auto_done_at', null)
      .gte('delivery_date', horizon)
      .not('status', 'in', `(${CLOSED_STAGES.map(s => `"${s}"`).join(',')})`)
      /*
       * Непідтверджений сет не оглядаємо.
       *
       * Дата в ньому — «завтра» за замовчуванням форми, а не домовленість
       * із клієнтом. Огляд узяв би на неї номер ящика й записав його в
       * Бітрікс, хоча везти завтра ніхто не збирається. Після дзвінка
       * оператора сет повертається в чергу вже з погодженим днем.
       */
      .or(NOT_HELD_SET_FILTER)

    // Названі замовлення — коли Бітрікс щойно сказав, що саме змінилось
    if (orderIds?.length) query = query.in('id', orderIds)

    const { data } = await query.order('created_at', { ascending: true }).limit(limit)

    const orders = (data ?? []) as Row[]
    result.looked = orders.length

    for (const order of orders) {
      /**
       * Що саме зараз оглядаємо.
       *
       * Черга йде за часом надходження, і з боку оператора це довга пауза,
       * у якій незрозуміло, чи щось узагалі відбувається. Запис про поточне
       * замовлення робить роботу видимою.
       */
      await service.from('app_settings').upsert({
        key: 'autopilot_now',
        value: {
          external_id: order.external_id,
          customer: order.customer_name,
          at: new Date().toISOString(),
        },
        updated_at: new Date().toISOString(),
      }, { onConflict: 'key' })

      let { count } = await service
        .from('order_items').select('id', { count: 'exact', head: true })
        .eq('order_id', order.id).eq('removed', false)

      /*
       * Порожнє замовлення з сайту добираємо з самого сайту.
       *
       * Сайт заводить угоду в Бітріксі й кладе в неї товари — але 30
       * жовтня поклав не в усі: #201275 і #201278 простояли порожніми
       * годинами, хоч у замовленні на сайті лежало шістнадцять позицій
       * на 2961,90 ₴. Склад бачив «0 ₴, бракує товари».
       *
       * Угода не єдине джерело: її ключ — це ключ замовлення
       * WooCommerce, і до нього в нас є доступ. Тож коли порожньо,
       * питаємо першоджерело, а не чекаємо, доки хтось помітить.
       */
      if (!count && order.platform === 'site' && order.bitrix_deal_id) {
        const filled = await fillFromSite(service, order)
        if (filled) { count = filled; result.refilled = (result.refilled ?? 0) + 1 }
      }

      /*
       * Сету позиції брати нізвідки, крім каталогу.
       *
       * Його заявка не має ні замовлення на сайті, ні товарів в угоді:
       * у Бітріксі це сама назва. Тож рядок складаємо з картки 1С —
       * той самий, що його ставить підтвердження дзвінка. Тут він на
       * випадок, коли заявка прийшла іншим шляхом або рядок не став
       * тоді: бланк без позиції — аркуш із порожньою таблицею.
       */
      if (!count && isSetOrder(order)) {
        const { ensureSetItem } = await import('@/lib/set-items')
        const done = await ensureSetItem(service, order.id)
        if (!done.error) { count = 1; result.refilled = (result.refilled ?? 0) + 1 }
      }

      /*
       * Позиції є в замовленні, а в угоді порожньо.
       *
       * Бланк від цього не страждає — він читає замовлення, — але 1С
       * читає угоду, а з 1С бере комплектація. Таке замовлення
       * виглядає зібраним і доходить до складу накладною без жодного
       * рядка. Тож порожню угоду наповнюємо тим, що вже є в
       * замовленні; у непорожню не лізьмо — там працювали інші.
       */
      if (count && order.bitrix_deal_id) {
        const { fillDealRows } = await import('@/lib/bitrix-deal')
        const sent = await fillDealRows(service, order.id)
        if (sent.filled) result.refilled = (result.refilled ?? 0) + 1
      }

      const problems = missingFields(order, count ?? 0)
      const patch: Record<string, unknown> = {}
      const crm: Record<string, unknown> = {}

      /*
       * Близнюка далі не ведемо.
       *
       * Усе, що нижче, готує замовлення до складу: бере номер із
       * журналу, ставить склад, виштовхує картку на дошку. Для другого
       * примірника кожна з цих дій — зайвий ящик, зайвий номер і зайвий
       * рядок у чергу комплектації. Тож зупиняємось тут і лишаємо
       * помітку з номером старшого примірника, щоб оператору не треба
       * було шукати, котре з двох справжнє.
       */
      const twin = await twinOf(service, order)
      if (twin) {
        const which = twin.manual_number != null
          ? `№${twin.manual_number}`
          : twin.external_id ?? 'попереднього'

        /*
         * Доведений дубль закриваємо самі.
         *
         * Доти ми лише писали «перевірте й скасуйте зайве» — і зайве
         * лишалось висіти в «Потребує уваги», поки до нього дійдуть
         * руки. 20 листопада таких висіло двоє за день, і обидва
         * довелось закривати оператору; за цей час друге замовлення
         * бачать на дошці, в журналі й у складі.
         *
         * Скасовуємо лише те, що доведене відбитком кошика, і лише
         * поки з ним ніхто не почав працювати: номера в нього ще
         * немає, бланк не пішов, стадія — «В обробці». Угоду в
         * Бітріксі закриваємо тією ж дією, щоб 1С не забрала її вслід
         * за оригіналом.
         */
        const untouched = order.manual_number == null
          && (order.status === 'В обробці' || order.status === 'ПЕРЕДЗАМОВЛЕННЯ')

        if (untouched && await sameCart(order, twin)) {
          const canceled = stageId('Скасовано')
          if (order.bitrix_deal_id && canceled) {
            try {
              await updateDealChecked(Number(order.bitrix_deal_id), {
                STAGE_ID: canceled,
                [FIELD.boxNumber]: '',
                COMMENTS: `Дубль замовлення ${which} — той самий кошик на сайті`,
              })
            } catch (e) {
              console.error('duplicate deal close failed:', e instanceof Error ? e.message : e)
            }
          }
          patch.status = 'Скасовано'
          patch.cancel_reason = DUPLICATE_REASON
          patch.auto_problem = `дубль замовлення ${which} — той самий кошик на сайті, `
            + 'скасовано автоматично'
          patch.duplicate_of = twin.id
          patch.auto_done_at = new Date().toISOString()
          await service.from('orders').update(patch).eq('id', order.id)
          touched = order.id
          result.twins++
          continue
        }

        patch.auto_problem = `схоже на дублікат ${which} — та сама сума й телефон; `
          + 'перевірте й скасуйте зайве'
        /*
         * Посилання, а не самий лише напис.
         *
         * За написом у «потребує уваги» решта системи близнюка не
         * впізнає: журнал номерів і дошка бачать два рівноправні
         * замовлення на той самий телефон і день — і Trello, не вміючи
         * вибрати між ними, лишає без номера обидві картки. Саме так
         * сімнадцяте сьогодні лишилось без картки взагалі.
         */
        patch.duplicate_of = twin.id
        patch.auto_done_at = new Date().toISOString()
        await service.from('orders').update(patch).eq('id', order.id)
        touched = order.id
        result.problems++
        result.twins++
        continue
      }

      /**
       * Зона й склад — з адреси. Те, що вибрав покупець, буває не тим
       * складом, звідки реально везуть.
       *
       * Якщо геокодер мовчить, замовлення не отримує вироку «адресу не
       * розпізнано»: воно просто лишається в черзі. Відмова сервісу — не
       * факт про адресу.
       */
      if (isPickup(order.address)) {
        /*
         * Самовивіз — склад не з карти, а з точки, куди прийде клієнт.
         *
         * Карта зон тут ні до чого: в адресі стоїть магазин, і огляд
         * доти або лишав склад порожнім, або ставив той, у чию зону
         * впав сам магазин. Оператор щоразу правив це руками, а до
         * правки замовлення висіло в «потребує уваги» з припискою про
         * номер будинку.
         */
        if (!order.warehouse_pinned && order.warehouse !== PICKUP_WAREHOUSE) {
          patch.warehouse = PICKUP_WAREHOUSE
          crm[FIELD.warehouse] = WAREHOUSE_ID[PICKUP_WAREHOUSE] ?? ''
          result.rezoned++
        }
      } else if (order.address?.trim()) {
        try {
          const zone = await resolveAddress(service, order.address, order.delivery_date)
          // Район або село — для аналітики доставок
          patch.area = areaFromDisplay(zone.point?.display_name) ?? null

          if (zone.zone) {
            /*
             * Зону записуємо лише тоді, коли їй можна вірити.
             *
             * Приблизний збіг — це вулиця без номера або сам населений
             * пункт, і точка лягає туди, де стоїть центр міста. Склад за
             * нею ми свідомо не міняємо (нижче), а зону доти писали —
             * і в списку виходило «zone_1, Гуртівня», де одне суперечить
             * іншому. Так замовлення №21 за 24 жовтня простояло весь
             * день: вулиці Зимновідської геокодер не знає, точка впала в
             * центр, зона записалась чужа.
             */
            if (!zone.point?.approximate) patch.delivery_zone = zone.zone

            /**
             * Склад міняємо лише за точним збігом.
             *
             * Приблизний — це вулиця без номера будинку, а довга вулиця
             * перетинає кілька зон: переставити за ним склад означає
             * відправити замовлення в інший кінець міста з виглядом
             * упевненості.
             */
            if (order.warehouse_pinned) {
              /*
               * Склад обрала людина — огляд його не чіпає.
               *
               * Оператор бачить те, чого не бачить геокодер: що кав'ярня за
               * цією адресою обслуговується з іншого складу, що сьогодні там
               * ремонт, що клієнт домовився окремо. Переставити його вибір
               * назад означає сперечатися з людиною, яка знає більше.
               */
              if (zone.warehouse && zone.warehouse !== order.warehouse) {
                problems.push(`за адресою вийшов би ${zone.warehouse}, лишаємо обраний`)
              }
            } else if (zone.point?.approximate) {
              problems.push(zone.note ?? 'зона приблизна — перевірте склад')
            } else if (zone.nearMeters && zone.warehouse) {
              /*
               * Зону взято з запасом — склад ставимо, але вголос.
               *
               * Інакше замовлення лишалось би без складу через двісті
               * метрів неточності межі, а так воно їде, і поруч написано,
               * звідки взявся склад.
               */
              if (zone.warehouse !== order.warehouse) {
                patch.warehouse = zone.warehouse
                crm[FIELD.warehouse] = WAREHOUSE_ID[zone.warehouse] ?? ''
                result.rezoned++
              }
              problems.push(zone.note ?? 'зону взято за найближчою межею')
            } else if (zone.warehouse && zone.warehouse !== order.warehouse) {
              patch.warehouse = zone.warehouse
              crm[FIELD.warehouse] = WAREHOUSE_ID[zone.warehouse] ?? ''
              result.rezoned++
            }
          } else if (order.warehouse_pinned && order.warehouse) {
            // Склад уже обрано людиною, тож «оберіть склад вручну» тут
            // не порада, а плутанина: питання не до складу, а до адреси
            problems.push('адреса не впізнана в межах зон — перевірте її написання')
          } else {
            problems.push(zone.note ?? 'зона доставки не визначена')
          }
        } catch (e) {
          if (e instanceof GeocoderUnavailable) {
            result.postponed++
            // Решту проходу теж немає сенсу продовжувати: сервіс той самий
            break
          }
          throw e
        }
      }

      /*
       * Номер із журналу — щойно відома дата.
       *
       * Раніше номер не видавався, якщо огляд знайшов бодай одну хибу, —
       * а найчастіша з них, «період доставки», до ящика не має стосунку
       * зовсім. Замовлення через це доїжджали до «Виконано» без номера:
       * склад збирав ящик, якого немає в журналі. Хиба лишається
       * записаною й видимою, але номер замовлення отримує.
       */
      if (order.manual_number == null && order.delivery_date) {
        /*
         * Імʼя замовлення в журналі — одразу.
         *
         * Доти рядок кілька секунд стояв нічийним, і паралельний прохід
         * устигав забрати той самий номер собі.
         */
        const reserved = await reserveNumber(
          service, order.delivery_date, order.customer_name ?? 'замовлення з сайту',
          order.id,
        )
        /*
         * Номер видав журнал — отже, він є.
         *
         * Доти ми брали число лише тоді, коли його встигли вписати і в
         * Google-таблицю: немає аркуша на місяць — немає номера. Тепер
         * головний журнал, а негаразди з аркушем стають приміткою поруч
         * із замовленням, а не відмовою видати число.
         */
        if (reserved.number > 0) {
          /**
           * Номер зберігаємо тієї ж миті.
           *
           * У журналі він уже зайнятий — ім'я вписане. Якщо впасти між цим і
           * кінцем обходу, рядок лишиться зайнятим ніким, а наступний прохід
           * візьме наступний номер і так само лишить по собі дірку.
           */
          await service.from('orders')
            .update({ manual_number: reserved.number, number_source: reserved.source })
            .eq('id', order.id)

          // Журнал має знати не лише що номер зайнято, а й ким
          await linkNumber(service, {
            date: order.delivery_date, number: reserved.number, orderId: order.id,
          })

          crm[FIELD.boxNumber] = String(reserved.number)
          result.numbered++
          // Аркуш складу не прийняв рядок — номер лишається, але про це видно
          if (reserved.note) problems.push(reserved.note)
        } else {
          problems.push(reserved.note ?? 'номер із журналу не взявся')
        }
      }

      /*
       * Період в угоді — той, що в замовленні.
       *
       * Сайт ставить у поле номер вікна зі свого списку, а підпис цього
       * номера в Бітріксі спільний на всю мережу: Гуртівні, яка возить
       * до двадцятої одним вікном з вісімнадцятої, він каже «17:00 -
       * 20:00». Картку малюють із цього підпису — і склад читає чужу
       * годину.
       *
       * Ставимо значення, підпис якого дослівно збігається з нашим
       * періодом. Немає такого — не чіпаємо: домовлене окремо вікно
       * («16:00-19:30») краще лишити, ніж підмінити схожим.
       */
      if (order.delivery_slot && order.bitrix_deal_id) {
        const id = await slotId(order.delivery_slot)
        const back = id ? await slotLabel(String(id)) : null
        if (id && back && normalizeSlot(back) === normalizeSlot(order.delivery_slot)) {
          crm[SLOT_FIELD] = String(id)
        }
      }

      if (Object.keys(crm).length && order.bitrix_deal_id) {
        await updateDealChecked(Number(order.bitrix_deal_id), crm)
      }

      patch.auto_problem = problems.length ? problems.join(', ') : null
      /**
       * Оглянуте більше не переглядаємо — навіть із хибами.
       *
       * Хиба тут здебільшого стала: адреса в селі, якого геокодер не знає,
       * такою й лишиться. Тримати ці замовлення в черзі означало б щоразу
       * впиратись у них і не доходити до нових. Що не склалось, видно
       * оператору написом «потребує уваги», а повторний огляд починає
       * синхронізація, щойно адресу поправлять.
       */
      patch.auto_done_at = new Date().toISOString()

      await service.from('orders').update(patch).eq('id', order.id)

      /*
       * Склад переставили — бланк має піти туди ж.
       *
       * Інакше новий склад про замовлення не дізнається зовсім, а старий
       * чекатиме дарма. Та сама біда, що й при правці руками.
       */
      if (patch.warehouse && patch.warehouse !== order.warehouse && order.chat_sent_at) {
        await service.from('orders').update({ chat_sent_at: null }).eq('id', order.id)
        const { sendOrderSheet } = await import('@/lib/bitrix-chat')
        await sendOrderSheet(service, order.id)
      }

      touched = order.id
      if (problems.length) result.problems++
      else reviewed.push(order.id)
    }

    /*
     * Оглянуте одразу їде на дошку.
     *
     * Склад і період у нього вже є, отже картка може стати в чергу
     * комплектації просто зараз. Чекати на окремий прохід Trello — це
     * три хвилини, протягом яких замовлення лежить у «Нових» і складу
     * невидиме.
     *
     * Невдача тут нічого не ламає: той самий прохід підбере картку
     * пізніше, тому мовчки ловимо помилку й рушаємо далі.
     */
    if (reviewed.length) {
      try {
        const { enrichNewCards } = await import('@/lib/trello-cards')
        const cards = await enrichNewCards(service, { orderIds: reviewed })
        result.carded = cards.moved
      } catch (e) {
        console.error('trello after review:', e instanceof Error ? e.message : e)
      }
    }

    /*
     * Ті, кого свого часу не взяв аркуш, — окремим заходом.
     *
     * Огляд до них не повернеться: вони вже оглянуті. А хиба в них
     * минуща — аркуш на наступний місяць заводять пізніше, ніж падають
     * перші замовлення на нього, і напис «Таблицю на 2026-12 не
     * вказано» висить на них уже після того, як таблиця з'явилась.
     */
    const sheets = await repairSheetRows(service)
    if (sheets.fixed) result.resheeted = sheets.fixed
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
  }

  if (touched) await broadcastOrderChange(touched, 'items')

  // Черга скінчилась — прибираємо позначку, щоб не висіла назавжди
  await service.from('app_settings')
    .delete().eq('key', 'autopilot_now')
    .then(() => {}, () => {})

  return result
}
