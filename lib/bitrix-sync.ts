import { acquireLease } from '@/lib/job-lease'
/**
 * Замовлення з сайту — з Бітрікса в Мерчант.
 *
 * Сайт складає замовлення в CRM, і для Мерчанта вона першоджерело: ми не
 * вигадуємо їх наново, а забираємо. Забираємо лише те, що змінилось — у
 * воронці сто двадцять тисяч угод, і повне вичитування не має сенсу ні разу
 * на п'ять хвилин, ні взагалі.
 */
import { randomBytes, createHash } from 'node:crypto'
import { bitrix } from '@/lib/bitrix'
import { createServiceClient } from '@/lib/supabase/service'
import { stageName, CLOSED_STAGES } from '@/lib/bitrix-stages'
import { deliveryDayFor } from '@/lib/delivery-day'
import { loadShopHours } from '@/lib/shop-hours'
import { loadPeriods, acceptUntilFor, slotLabelFor } from '@/lib/delivery-periods'
import { WAREHOUSE_ID, CATEGORY_ID, updateDealChecked } from '@/lib/bitrix-deal'
import {
  bareName, specFromAttr, unitFromRow, needsOwnQuery, type Spec,
} from '@/lib/catalog-match'
import { slotLabel } from '@/lib/bitrix-slots'
import { noteExternalNumber, numberHeldByOther } from '@/lib/number-register'
import { onStatusChanged } from '@/lib/bitrix-chat'
import { logOrderEvent } from '@/lib/order-events'
import { broadcastOrderChange } from '@/lib/order-broadcast'
import { moveNumber, noteNumberInSheet } from '@/lib/manual-register'
import { splitPersona } from '@/lib/phone'
import { shippingOf } from '@/lib/order-shipping'

type Service = ReturnType<typeof createServiceClient>

/** Чиї замовлення веде майданчик, а не ми */
const MARKETPLACE_PLATFORMS = new Set(['maudau', 'rozetka', 'prom'])

const WAREHOUSE_BY_ID = new Map(
  Object.entries(WAREHOUSE_ID).map(([name, id]) => [String(id), name]),
)
interface Deal {
  ID: string
  TITLE: string
  STAGE_ID: string
  CONTACT_ID: string | null
  OPPORTUNITY: string
  DATE_CREATE: string
  DATE_MODIFY: string
  COMMENTS: string | null
  UF_CRM_1607510002583: string | null   // номер ящика
  UF_BILL_ADRESS_LIST: string | null    // склад
  UF_CRM_1606047095: string | null      // дата доставки
  UF_CRM_1606047143435: string | null   // період
  UF_CRM_1606294264905: string | null   // адреса
  UF_DEST_PERSONA: string | null
  UF_ORDER_KEY: string | null
  UF_SHIPPING: string | null            // спосіб доставки
}

/**
 * Чим їде замовлення.
 *
 * 176 — наш кур'єр за нашим графіком, 425 — Нова Пошта. Різниця не
 * косметична: НП-замовлення приходять без дати доставки, бо її ще нема
 * з ким домовляти, і в списку по днях вони не належать жодному дню.
 * Поки ми цього поля не читали, вони лежали в базі невидимими — і так
 * пролежали півсотні.
 */
const SHIPPING_KIND: Record<string, string> = { '176': 'courier', '425': 'np' }

/**
 * Кому належить угода: знайденому за її номером чи знайденому за нашим ключем.
 *
 * Порядок тут і є суттю. Номер угоди в замовленні з'являється останнім —
 * уже після того, як угода створена в Бітріксі, — тож у перші секунди
 * життя угоди знайти її можна лише за ключем. Якщо не шукати за ним,
 * вийде друге замовлення на ту саму угоду; саме так і виходило.
 *
 * `claim` каже, що номер угоди замовленню ще треба дописати.
 */
export function ownerOfDeal<T>(
  byDealId: T | null | undefined,
  byOrderKey: T | null | undefined,
): { order: T; claim: boolean } | null {
  if (byDealId) return { order: byDealId, claim: false }
  if (byOrderKey) return { order: byOrderKey, claim: true }
  return null
}

const DEAL_FIELDS = [
  'ID', 'TITLE', 'STAGE_ID', 'CONTACT_ID', 'OPPORTUNITY', 'DATE_CREATE', 'DATE_MODIFY',
  'COMMENTS', 'UF_CRM_1607510002583', 'UF_BILL_ADRESS_LIST', 'UF_CRM_1606047095',
  'UF_CRM_1606047143435', 'UF_CRM_1606294264905', 'UF_DEST_PERSONA', 'UF_ORDER_KEY',
  'UF_SHIPPING',
]

/** Телефони й імена контактів — одним запитом на всю сторінку угод. */
async function contacts(ids: string[]) {
  const map = new Map<string, { name: string; phone: string | null }>()
  if (!ids.length) return map

  const rows = await bitrix<{
    ID: string; NAME: string | null; LAST_NAME: string | null
    PHONE?: { VALUE: string }[]
  }[]>('crm.contact.list', {
    filter: { ID: ids },
    select: ['ID', 'NAME', 'LAST_NAME', 'PHONE'],
  })

  for (const c of rows ?? []) {
    map.set(c.ID, {
      name: [c.LAST_NAME, c.NAME].filter(Boolean).join(' ').trim(),
      phone: c.PHONE?.[0]?.VALUE ?? null,
    })
  }
  return map
}

interface Row {
  PRODUCT_ID: string; PRODUCT_NAME: string; PRICE: string; QUANTITY: string
  MEASURE_NAME?: string | null
}

/**
 * Одиниця позиції.
 *
 * Бітрікс присилає свою міру — «кг», «шт», «Пачка». Писати всюди «шт»
 * означало б показати «0.6 шт філе» там, де насправді 600 грамів: комірник
 * збере не те, а оператор не помітить.
 */
const unitOf = (row: Row): string =>
  unitFromRow(row.MEASURE_NAME, Number(row.QUANTITY))

/**
 * Одиниця з нашого каталогу, а не з того, що пришле Бітрікс.
 *
 * Сайт заводить позиції рядком — без номера товару, — і мірою ставить
 * свою усталену «Штуку» всьому підряд. Замовлення №7 за 31 жовтня через
 * це поїхало з «20.3 шт» філе замість 20.3 кг, і виправити це з
 * Мерчанта не виходило: кожне збереження вписувало штуки заново.
 *
 * Наш каталог знає правду — в атрибуті «Одиниця». Шукаємо товар спершу
 * за зв'язком через номер у Бітріксі, тоді просто за назвою. Не
 * знайшли — лишається те, що сказав Бітрікс.
 */
async function catalogUnits(
  service: Service, rows: Row[], ourByBitrix: Map<number, string>,
): Promise<(row: Row) => Spec> {
  const byOurId = new Map<string, Spec>()
  const byName = new Map<string, Spec>()

  const ids = [...new Set([...ourByBitrix.values()])]
  const names = [...new Set(rows.map(r => bareName(r.PRODUCT_NAME)).filter(Boolean))]

  try {
    if (ids.length) {
      const { data } = await service
        .from('products').select('id, attributes').in('id', ids)
      for (const p of data ?? []) {
        const spec = specFromAttr(p.attributes as Record<string, string> | null)
        if (spec) byOurId.set(p.id as string, { ...spec, productId: p.id as string })
      }
    }

    if (names.length) {
      const take = (p: { id: unknown; name: unknown; attributes: unknown; status: unknown }) => {
        const spec = specFromAttr(p.attributes as Record<string, string> | null)
        if (!spec) return
        const key = (p.name as string).trim()
        /* Знятий з продажу товар теж годиться — одиниця в нього та сама, —
           але чинний головніший: назви в каталозі повторюються */
        if (p.status === 'active' || !byName.has(key)) {
          byName.set(key, { ...spec, productId: p.id as string })
        }
      }

      const { data } = await service
        .from('products').select('id, name, attributes, status').in('name', names)
      for (const p of data ?? []) take(p)

      /*
       * Назви з комою й лапками доводиться питати поодинці.
       *
       * `.in()` складає значення в один рядок через кому, і назва на
       * кшталт «Сир кремовий натуральний ТМ "Млековіта", 125 г» у ньому
       * розпадається — товар просто не знаходиться, без жодної помилки.
       * Перевірено: з трьох назв повернулись дві, а `.eq()` знайшов ту
       * третю одразу. У нашому каталозі таких назв повно — «Ковбаса
       * "Дрогобицька" в/г, упак», «Пельмені "Родинні" ТМ "Галицька
       * Свіжина", 700 г».
       *
       * Тому недобрані питаємо поштучно. Їх одиниці на угоду, і краще
       * кілька зайвих запитів, ніж позиція, яка мовчки доїде до 1С
       * порожнім полем.
       */
      for (const name of names) {
        if (byName.has(name) || !needsOwnQuery(name)) continue
        const { data: one } = await service
          .from('products').select('id, name, attributes, status')
          .eq('name', name).order('status').limit(5)
        for (const p of one ?? []) take(p)
      }
    }
  } catch {
    // Каталог не відповів — працюємо, як працювали досі
  }

  return (row: Row) => {
    const our = ourByBitrix.get(Number(row.PRODUCT_ID))
    return (our ? byOurId.get(our) : undefined)
      ?? byName.get(bareName(row.PRODUCT_NAME))
      ?? { unit: unitOf(row), pack: 0 }
  }
}

/**
 * Позиції одразу для багатьох угод.
 *
 * Бітрікс уміє приймати пачку викликів одним запитом — п'ятдесят за раз.
 * Поодинці це був би запит на кожну угоду, тобто сотня запитів на одну
 * синхронізацію.
 */
async function productRows(dealIds: string[]) {
  const out = new Map<string, Row[]>()

  for (let i = 0; i < dealIds.length; i += 50) {
    const chunk = dealIds.slice(i, i + 50)
    const cmd: Record<string, string> = {}
    for (const id of chunk) cmd[`d${id}`] = `crm.deal.productrows.get?id=${id}`

    const res = await bitrix<{
      result: Record<string, Row[]>
      result_error?: Record<string, unknown>
    }>('batch', { halt: 0, cmd })

    /*
     * Порожньо — це не те саме, що «не відповіли».
     *
     * Коли підзапит падає (а під навантаженням Бітрікс зрізає саме їх),
     * у відповіді для цієї угоди немає нічого. Раніше ми писали сюди
     * порожній список — і далі він означав «товарів немає», тобто склад
     * замовлення стирався. Шість одночасних проходів так вичистили
     * замовлення до нуля.
     *
     * Тепер угоду, про яку нам не сказали, просто не згадуємо: позиції
     * лишаються як були, а наступний прохід спитає ще раз.
     */
    for (const id of chunk) {
      const rows = res?.result?.[`d${id}`]
      if (Array.isArray(rows) && !res?.result_error?.[`d${id}`]) out.set(id, rows)
    }
  }
  return out
}

export interface SyncResult {
  seen: number
  created: number
  updated: number
  /** Де спинились — щоб продовжити добір наступним викликом */
  nextPage?: number | null
  /** Номери, які не вдалося перенести в журналі — щоб це не губилось мовчки */
  notes?: string[]
  /** Угоди маркетплейсних замовлень — їх веде майданчик, ми їх не чіпаємо */
  skipped?: number
  /** Скільки разів стадія з угоди виявилась старішою за наш статус */
  keptStatus?: number
  error?: string
}

/**
 * Забирає з Бітрікса угоди, змінені від `since`.
 *
 * Угоди, створені з наших же ручних замовлень, теж сюди потрапляють — і це
 * правильно: якщо оператор пересунув таке замовлення в CRM, Мерчант має
 * показувати те саме.
 */
export async function syncSiteOrders(...args: Parameters<typeof syncSiteOrdersUnlocked>): Promise<SyncResult> {
  if (args[1].dealIds?.length) return syncSiteOrdersUnlocked(...args)
  const release = await acquireLease('bitrix-sweep', 600)
  if (!release) return { seen: 0, created: 0, updated: 0, skipped: 1 }
  try { return await syncSiteOrdersUnlocked(...args) } finally { await release() }
}

async function syncSiteOrdersUnlocked(
  service: Service,
  { since, maxPages = 10, dealIds, byCreated = false, startPage = 0 }: {
    since?: string
    maxPages?: number
    /** Конкретні угоди — коли Бітрікс сам сказав, яка саме змінилась */
    dealIds?: (string | number)[]
    /**
     * Шукати за датою створення, а не зміни.
     *
     * Для щоденної роботи важить зміна: що поправили, те й перечитуємо. Але
     * коли добираємо минуле, замовлення тижневої давнини ніхто вже не чіпає
     * — його знайде лише дата створення.
     */
    byCreated?: boolean
    /** З якої сторінки продовжити — довгий добір іде частинами */
    startPage?: number
  },
): Promise<SyncResult> {
  const result: SyncResult = { seen: 0, created: 0, updated: 0 }
  /**
   * Останнє зачеплене замовлення — для одного сповіщення наприкінці.
   *
   * Сповіщати про кожне окремо означає сотню повідомлень за прохід, і
   * сторінка, яка перечитує себе на кожне, перестає відповідати.
   */
  let touched: string | null = null
  /** Угоди, яким ми виправили день доставки: #угоди → з чого на що */
  const fixedDays = new Map<number, { from: string | null; to: string | null }>()
  /*
   * Години складів — копія з сайту.
   *
   * Період в угоді лежить числом, і підпис до нього Бітрікс тримає один
   * на портал. Та сайт тримає години по складах. Пояснення — у
   * `lib/shop-hours.ts`.
   */
  const shopHours = await loadShopHours(service)
  /* Ручні правки періодів — вони старші за те, що віддав сайт */
  const periods = await loadPeriods(service)

  try {
    for (let page = 0; page < maxPages; page++) {
      const filter: Record<string, unknown> = { CATEGORY_ID }
      if (dealIds?.length) filter.ID = dealIds
      else if (since) filter[byCreated ? '>=DATE_CREATE' : '>=DATE_MODIFY'] = since

      const deals = await bitrix<Deal[]>('crm.deal.list', {
        filter,
        select: DEAL_FIELDS,
        order: byCreated ? { ID: 'ASC' } : { DATE_MODIFY: 'ASC' },
        start: (startPage + page) * 50,
      })

      if (!deals?.length) break
      result.seen += deals.length

      /*
       * Мить, якою датований цей знімок.
       *
       * Далі по сторінці йдемо рядок за рядком, і на сотню угод це
       * секунди. Усе, що оператор змінить у Мерчанті після цієї миті,
       * новіше за будь-що в знімку.
       */
      const snapshotAt = Date.now()

      const people = await contacts(
        [...new Set(deals.map(d => d.CONTACT_ID).filter(Boolean) as string[])],
      )
      const rowsByDeal = await productRows(deals.map(d => d.ID))

      for (const deal of deals) {
        const person = deal.CONTACT_ID ? people.get(deal.CONTACT_ID) : undefined
        const status = stageName(deal.STAGE_ID) ?? deal.STAGE_ID
        /*
         * Чи знаємо ми склад цієї угоди просто зараз.
         *
         * Якщо Бітрікс про неї не відповів, позиції не чіпаємо зовсім:
         * краще показати вчорашній склад, ніж стерти сьогоднішній.
         */
        const knownRows = rowsByDeal.has(deal.ID)
        const rows = rowsByDeal.get(deal.ID) ?? []

        /*
         * Контакта в угоді може не бути зовсім — тоді ім'я, телефон і
         * пошта стоять одним рядком у полі «отримувач». Без розбору
         * замовлення лишалось без телефону, а отже без клієнта, без
         * історії покупок і без картки в Trello, яку нема за чим зчепити.
         */
        const persona = splitPersona(deal.UF_DEST_PERSONA)

        /*
         * Вечірнє замовлення сьогодні вже не поїде.
         *
         * Сайт інколи віддає в ньому день, якого сам не пропонував, —
         * сьогоднішній, із періодом, що вже минув. Правило й пояснення —
         * у `lib/delivery-day.ts`.
         */
        const warehouse = WAREHOUSE_BY_ID.get(deal.UF_BILL_ADRESS_LIST ?? '') ?? null

        const day = deliveryDayFor(
          deal.DATE_CREATE,
          deal.UF_CRM_1606047095?.slice(0, 10) || null,
          /* Прийом свій у кожного складу: Гуртівня бере довше */
          acceptUntilFor(periods, warehouse),
        )
        /*
         * Закритих не чіпаємо.
         *
         * Виправляти день замовленню, яке вже виконали чи скасували,
         * нема навіщо: везти його не будуть. А повний перечит угод за
         * місяці назад інакше переписав би дати сотням торішніх —
         * і в Бітріксі, де їх читають як історію.
         */
        if (day.fixed && !CLOSED_STAGES.includes(status)) {
          fixedDays.set(Number(deal.ID), { from: day.from, to: day.date })
        } else if (day.fixed) {
          day.date = day.from
        }

        const fields = {
          external_id: `BX-${deal.ID}`,
          platform: 'site',
          bitrix_deal_id: Number(deal.ID),
          order_date: deal.DATE_CREATE.slice(0, 10),
          /*
           * Порожнє поле — це не дата.
           *
           * Бітрікс віддає незаповнену дату доставки порожнім рядком, а
           * не відсутністю. `''.slice(0, 10)` дає знову порожній рядок,
           * і Postgres відмовляє всій вставці: «invalid input syntax for
           * type date». Два жовтневі замовлення так і не потрапили в
           * Мерчант — вони просто не мали дати.
           */
          delivery_date: day.date,
          /*
           * Спосіб доставки — поле угоди, а де його немає — адреса.
           *
           * Поле заповнює сайт, і для сайтових замовлень цього досить.
           * Але угоду заводять і руками, і тоді воно лишається порожнім:
           * замовлення Скорецької Яни на відділення в Овручі через це
           * стояло в черзі 9 грудня поруч із ящиками кур'єра. Адреса в
           * таких замовленнях каже все сама — див. `lib/order-shipping`.
           */
          shipping: shippingOf(
            SHIPPING_KIND[(deal.UF_SHIPPING ?? '').trim()] ?? null,
            deal.UF_CRM_1606294264905 ?? null,
          ),
          delivery_slot:
            slotLabelFor(periods, shopHours, warehouse, deal.UF_CRM_1606047143435)
            ?? await slotLabel(deal.UF_CRM_1606047143435),
          warehouse,
          customer_name: person?.name || persona.name || deal.TITLE,
          customer_phone: person?.phone ?? persona.phone,
          address: deal.UF_CRM_1606294264905 ?? null,
          status,
          /*
           * Суму рахуємо з позицій, а не беремо з поля угоди.
           *
           * Поле «сума» в цій воронці живе своїм життям: його виставили
           * вручну колись на початку, і далі воно не йде за позиціями.
           * Записати його через API теж не виходить — Бітрікс відповідає
           * «готово» й лишає старе число. Замовлення №9 показувало 3860 ₴
           * у списку й на бланку, а в редакторі — 3944,50: саме стільки
           * коштують його одинадцять позицій після звірки ваги.
           *
           * Позиції — це те, що справді збирають і за що платять, тож
           * рахуємо по них. Поле угоди лишається запасним варіантом для
           * угоди, у якій позицій немає зовсім.
           */
          total: knownRows && rows.length
            ? Math.round(rows.reduce(
                (sum, r) => sum + Number(r.PRICE) * Number(r.QUANTITY), 0) * 100) / 100
            : Number(deal.OPPORTUNITY ?? 0),
          commission: 0,
          manual_number: deal.UF_CRM_1607510002583
            ? Number(deal.UF_CRM_1607510002583) || null
            : null,
          customer_comment: deal.COMMENTS?.trim() || null,
          /* За назвою впізнаємо заявки на сети — див. `lib/order-sets.ts` */
          deal_title: deal.TITLE?.trim() || null,
          // Перелік теж лишаємо старим, коли складу не знаємо
          ...(knownRows ? {
            items: rows.map(r =>
              `${r.PRODUCT_NAME}, ${Number(r.QUANTITY)} ${unitOf(r)} x ${Number(r.PRICE)} грн`)
              .join('\n'),
          } : {}),
          updated_at: new Date().toISOString(),
        }

        const { updated_at: _timestamp, ...stableFields } = fields
        const fingerprint = createHash('sha256').update(JSON.stringify({ fields: stableFields, rows, knownRows })).digest('hex')
        let { data: existing } = await service
          .from('orders')
          .select('id, platform, status, address, delivery_date, manual_number, number_source, customer_phone, auto_problem, chat_sent_at, updated_at, sync_hash')
          .eq('bitrix_deal_id', Number(deal.ID)).maybeSingle()

        /*
         * Угоду могли завести ми самі — і секунду тому.
         *
         * Телефонне замовлення спершу лягає в Мерчант, потім створює
         * угоду в Бітріксі, потім записує її номер собі. Між другим і
         * третім кроком стоїть ще й вивантаження позицій, а це чотири-шість
         * секунд, протягом яких угода в Бітріксі вже є, а `bitrix_deal_id`
         * у замовлення ще немає. Синхронізація, що проходила в цю щілину,
         * не впізнавала угоду й заводила друге замовлення — те саме, на
         * той самий телефон і суму, але «з сайту». Чотири рази за місяць:
         * №46 шостого, №69 тринадцятого, №32 чотирнадцятого, №29 сімнадцятого.
         *
         * Шукаємо ще й за нашим ключем. Його Бітрікс отримує тією самою
         * командою, що створює угоду, тож він є від її першої миті —
         * щілини, в яку можна провалитись, просто не лишається.
         *
         * Угоди з сайту сюди не потрапляють: у них ключ свій,
         * `wc_order_…`, і жодному нашому external_id він не дорівнює.
         */
        const ourKey = deal.UF_ORDER_KEY?.trim()

        /*
         * Загашена угода переїзду — це не замовлення.
         *
         * Коли сет переїжджає на свіжу угоду, стару ми гасимо, а до її
         * ключа дописуємо «-stara». Та вона лишається в Бітріксі, і
         * синхронізація заводила з неї друге замовлення — з тим самим
         * іменем і тим самим номером ящика. 24 грудня через це №34
         * двічі пішов у чат складу, і комірник пакував його двічі.
         *
         * Для нас такої угоди немає зовсім: ні заводити з неї, ні
         * читати з неї статус.
         */
        if (ourKey?.endsWith('-stara')) {
          result.skipped = (result.skipped ?? 0) + 1
          continue
        }

        if (!existing && ourKey) {
          const { data: ours } = await service
            .from('orders')
            .select('id, platform, status, address, delivery_date, manual_number, number_source, customer_phone, auto_problem, chat_sent_at, updated_at, sync_hash')
            .eq('external_id', ourKey).maybeSingle()

          const owner = ownerOfDeal(existing, ours)
          if (owner?.claim) {
            await service.from('orders')
              .update({ bitrix_deal_id: Number(deal.ID) })
              .eq('id', owner.order.id).is('bitrix_deal_id', null)
            existing = owner.order
          }
        }

        if (existing) {
          const releaseOrder = await acquireLease(`status:${existing.id}`, 180)
          if (!releaseOrder) { result.notes = [...(result.notes ?? []), 'Угода зайнята — повторимо']; continue }
          try {
          if (existing.sync_hash === fingerprint && existing.status === status) {
            result.skipped = (result.skipped ?? 0) + 1
            continue
          }
          /*
           * Маркетплейсне замовлення цій синхронізації не належить зовсім.
           *
           * Угоду для нього завели ми самі, щоб склад його побачив, — але
           * господар даних там майданчик: і позиції, і суми, і статуси в
           * нього свої. Перечитувати їх з угоди означало класти другий
           * комплект позицій поверх першого (замовлення на 813 ₴ ставало
           * на 1626 ₴) і писати в статус слова з чужого словника.
           */
          if (MARKETPLACE_PLATFORMS.has(existing.platform as string)) {
            result.skipped = (result.skipped ?? 0) + 1
            continue
          }

          /**
           * Ручне замовлення ми ведемо самі.
           *
           * Воно народилось у Мерчанті: склад, період, адреса й позиції тут
           * точніші, ніж те, що з них вийшло в угоді. З Бітрікса беремо лише
           * статус — його там і міняють.
           */
          const ours = existing.platform === 'manual'

          /*
           * Привід оглянути замовлення ще раз.
           *
           * Адресу поправили — зону й склад треба перерахувати. Або
           * з'явився телефон там, де його бракувало: огляд устиг
           * записати «бракує телефону» й закрити замовлення, і без
           * повторного огляду воно так і лишилось би без номера.
           */
          /*
           * Статус зі знімка не кладемо поверх свіжішого свого.
           *
           * Прохід читає сторінку угод, а тоді йде по ній рядок за рядком
           * — на сотню угод це секунди. Якщо оператор перевів замовлення
           * саме в цю щілину, прохід дописував поверх нього стадію зі
           * знімка, зробленого до того. Замовлення верталось у «В
           * обробці» без жодного запису в журналі, оператор переводив
           * удруге — за один сьогоднішній ранок таких пар три: №24, №33
           * і №27, усі «В обробці → Комплектується» двічі поспіль.
           *
           * Звіряємося з миттю знімка, а не з годинником Бітрікса: обидва
           * часи тоді наші, і розбіжність годинників ні на що не впливає.
           * Зміна, зроблена до знімка, у ньому вже врахована — ми ж
           * пишемо стадію в угоду перед тим, як відповісти оператору.
           */
          const oursSeenAt = new Date(existing.updated_at as string).getTime()
          const staleStage = Number.isFinite(oursSeenAt)
            && oursSeenAt > snapshotAt
            && existing.status !== status

          const gainedPhone = !existing.customer_phone && !!fields.customer_phone
          const readdressed = !ours
            && (existing.address !== fields.address
              || (!!existing.auto_problem && gainedPhone))

          /* Статус лишаємо свій, решту полів беремо з угоди як завжди */
          const patch = ours
            ? (staleStage ? null : { status, updated_at: fields.updated_at })
            : (() => {
                const base = readdressed ? { ...fields, auto_done_at: null } : { ...fields }
                if (staleStage) delete (base as { status?: string }).status
                return base
              })()

          /*
           * Номер ящика з угоди не стирає наш і не міняє вже названий.
           *
           * Поле номера спільне: його заповнює і 1С, і ми. Прохід клав
           * звідти число як є — тож порожнє поле обнуляло номер, який
           * ми щойно видали, а чуже число мовчки ставало на місце
           * нашого. 9 грудня замовлення Меклич Уляни через це мало два
           * номери одночасно: 64 на бланку, що вже лежав у чаті складу,
           * і 65 в угоді та в списку.
           *
           * Правило просте й іде від складу: число, яке вже пішло на
           * бланку, — справжнє, бо саме його пишуть на ящику. Доки
           * бланка не було, число з угоди головніше: там його ставить
           * 1С, і ящик збиратимуть за ним. Свій номер при цьому
           * повертаємо в обіг, а не лишаємо висіти за ящиком, якого не
           * буде.
           */
          const dealBox = fields.manual_number as number | null
          const ourBox = existing.manual_number as number | null
          let boxToDeal: number | null = null

          if (!ours && patch && ourBox != null && dealBox !== ourBox) {
            if (dealBox == null || existing.chat_sent_at) {
              delete (patch as { manual_number?: number | null }).manual_number
              boxToDeal = ourBox
            } else if (existing.delivery_date) {
              const { releaseNumber } = await import('@/lib/manual-register')
              await releaseNumber(service, {
                number: ourBox,
                date: existing.delivery_date as string,
                reason: `в угоді стоїть №${dealBox}`,
              }).catch(() => false)
            }
          }

          if (patch) {
            const { data: applied, error } = await service.from('orders').update(patch)
              .eq('id', existing.id).eq('updated_at', existing.updated_at).select('id')
            if (error) throw error
            if (!applied?.length) { result.keptStatus = (result.keptStatus ?? 0) + 1; continue }
          }

          if (staleStage) result.keptStatus = (result.keptStatus ?? 0) + 1

          /* Наше число лишилось за замовленням — хай і в угоді буде воно */
          if (boxToDeal != null) {
            try {
              await updateDealChecked(Number(deal.ID), {
                UF_CRM_1607510002583: String(boxToDeal),
              })
            } catch (e) {
              console.error('box number to deal failed:', e instanceof Error ? e.message : e)
            }
          }

          if (!ours && knownRows) {
            await saveRows(service, existing.id as string, rows, Number(deal.ID))
          }

          /*
           * Стадію змінили в Бітріксі — кабінет покупця має знати теж.
           *
           * Статус міняють частіше саме там: оператор веде замовлення в
           * CRM, а Мерчант лише дізнається про це. Якби перенос на сайт
           * висів тільки на нашій кнопці, кабінет оновлювався б хіба
           * вряди-годи.
           */
          if (existing.status !== status) {
            try {
              const { pushStatusToSite } = await import('@/lib/site-status')
              await pushStatusToSite(service, existing.id as string)
            } catch (e) {
              console.error('site status failed:', e instanceof Error ? e.message : e)
            }
          }

          /**
           * Дату перенесли в Бітріксі — номер має переїхати в журналі.
           *
           * Перенесення через Мерчант журнал уже чинило, але день замовлення
           * частіше міняють у самій угоді: на складі тоді лишався аркуш, де
           * замовлення стоїть у вчорашньому дні, а комірник збирає за
           * аркушем. Тут той самий переїзд, тільки з іншого входу.
           */
          if (
            !ours
            && existing.number_source
            && existing.manual_number != null
            && existing.delivery_date
            && fields.delivery_date
            && existing.delivery_date !== fields.delivery_date
          ) {
            const moved = await moveNumber(service, {
              number: Number(existing.manual_number),
              fromDate: existing.delivery_date as string,
              toDate: fields.delivery_date,
              customerName: fields.customer_name || 'замовлення',
              orderId: existing.id as string,
            })
            if (moved.note) {
              result.notes = [...(result.notes ?? []), `№${existing.manual_number}: ${moved.note}`]
            }

            /*
             * Номер міг змінитись — старе число на новому дні бувало
             * зайняте. Тоді правимо і в себе, і в угоді: номер ящика
             * читають зі складу саме з Бітрікса.
             */
            if (moved.ok && moved.number !== Number(existing.manual_number)) {
              await service.from('orders')
                .update({ manual_number: moved.number }).eq('id', existing.id)
              await updateDealChecked(Number(deal.ID), {
                UF_CRM_1607510002583: String(moved.number),
              })
            }
          }

          /*
           * Номер, проставлений у 1С, журнал теж має побачити.
           *
           * Раніше такий номер приїжджав просто на замовлення, а в
           * журналі ящик лишався вільним — і наступне замовлення дня
           * спокійно отримувало те саме число. Запис робимо лише на
           * вільний рядок: чужий не перебиваємо.
           */
          /* Відхилене число в журнал не пишемо: за замовленням лишилось наше */
          if (boxToDeal == null && fields.manual_number != null && fields.delivery_date) {
            await noteExternalNumber(service, {
              date: fields.delivery_date,
              number: Number(fields.manual_number),
              orderId: existing.id as string,
              customerName: fields.customer_name ?? null,
            })

            /*
             * І в аркуш складу теж.
             *
             * Комірник працює за аркушем, а не за нашим журналом. Номер,
             * проставлений у 1С, доходив до Мерчанта й до картки Trello,
             * але навпроти сотого рядка в таблиці лишалась порожнеча — і
             * замовлення для складу не існувало.
             */
            await noteNumberInSheet(service, {
              date: fields.delivery_date,
              number: Number(fields.manual_number),
              customerName: fields.customer_name ?? '',
            })
          }

          /*
           * Статус міняють здебільшого в CRM — бланк має піти й тоді.
           *
           * Але не тоді, коли ми щойно вирішили лишити свій: зі застарілого
           * знімка сюди приходить стадія, якої вже немає. Оператор повернув
           * замовлення з комплектації в обробку — знімок досі каже
           * «Комплектується», і склад отримував бланк на замовлення, яке
           * щойно зняли з черги.
           */
          if (!staleStage && existing.status !== status) {
            /*
             * Зміна з Бітрікса теж належить журналу.
             *
             * Досі записувались лише ті, що робили в Мерчанті, — і коли
             * замовлення вранці поверталось із «Виконано» у «Спаковано»,
             * у журналі про це не було ні слова. Шукати причину
             * доводилось у стрічці угоди, і то якщо здогадатись.
             */
            await logOrderEvent(service, existing.id as string, 'status',
              { old: existing.status as string | null, new: status },
              { id: '', name: 'Бітрікс' })

            await onStatusChanged(service, existing.id as string, status)
            touched = existing.id as string
          }
          const { error: fingerprintError } = await service.from('orders').update({ sync_hash: fingerprint }).eq('id', existing.id)
          if (fingerprintError) throw fingerprintError
          result.updated++
          } finally { await releaseOrder() }
        } else {
          /**
           * Токен бланка — одразу при появі замовлення.
           *
           * Без нього посилання на бланк не існує, і в чат складу надсилати
           * нічого: замовлення доходило до комплектації, а комірник його не
           * бачив. Ручний прийом токен видавав, синхронізація — ні.
           */
          /*
           * Чужого номера нове замовлення не бере.
           *
           * Номер ящика приїжджає в полі угоди, і те саме число може
           * стояти в угоді, яку ми щойно загасили при переїзді сету на
           * свіжу. Тоді синхронізація заводила другий рядок із тим
           * самим номером — і на складі два ящики називались однаково.
           *
           * Число лишається за тим, хто його вже тримає; новий рядок
           * приходить без номера, і видно, що номера в нього нема.
           */
          const fresh = { ...fields } as Record<string, unknown>
          if (fields.manual_number != null && fields.delivery_date) {
            const taken = await numberHeldByOther(service, {
              date: fields.delivery_date as string,
              number: Number(fields.manual_number),
            })
            if (taken) {
              fresh.manual_number = null
              result.notes = [...(result.notes ?? []),
                `угода ${deal.ID}: №${fields.manual_number} уже за ${taken.external_id ?? 'іншим замовленням'}`]
            }
          }

          const { data: created, error } = await service
            .from('orders')
            .insert({ ...fresh, share_token: randomBytes(18).toString('base64url') })
            .select('id').single()

          if (created) {
            if (knownRows) await saveRows(service, created.id as string, rows, Number(deal.ID))
            touched = created.id as string
            result.created++

            if (fresh.manual_number != null && fields.delivery_date) {
              await noteExternalNumber(service, {
                date: fields.delivery_date,
                number: Number(fresh.manual_number),
                orderId: created.id as string,
                customerName: fields.customer_name ?? null,
              })
              await noteNumberInSheet(service, {
                date: fields.delivery_date,
                number: Number(fresh.manual_number),
                customerName: fields.customer_name ?? '',
              })
            }
          } else if (error?.code === '23505') {
            /*
             * Замовлення на цю угоду вже є — його щойно створили поруч.
             *
             * База тримає одну угоду за одним замовленням, і саме тому
             * сюди можна прийти лише в одному випадку: два проходи
             * зійшлись на одній угоді. Другий нічого не втратив — усе,
             * що він ніс, принесе наступний прохід, уже знайшовши
             * замовлення. Це не поламка, тож і в журнал як поламку не
             * пишемо.
             */
            result.skipped = (result.skipped ?? 0) + 1
          } else {
            /*
             * Невдала вставка більше не губиться.
             *
             * Доти помилка просто відкидалась, і прохід звітував «seen: 1,
             * created: 0» — тобто все гаразд, просто нічого не сталось.
             * Замовлення не існувало ніде, і дізнатись про це можна було
             * лише з Бітрікса очима.
             */
            result.notes = [
              ...(result.notes ?? []),
              `#${deal.ID}: ${error?.message ?? 'не вдалося створити'}`,
            ]
          }
        }
      }

      if (deals.length < 50) { result.nextPage = null; break }
      result.nextPage = startPage + page + 1
    }
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
  }

  /*
   * Про виправлений день кажемо вголос і в обидва боки.
   *
   * У Бітріксі день лишився б учорашнім — а там із замовленням працюють
   * оператори, і звідти його забирає 1С. У журналі замовлення без запису
   * вийшло б, що день помінявся сам собою.
   */
  for (const [dealId, { from, to }] of fixedDays) {
    if (!to) continue
    const { data: order } = await service.from('orders')
      .select('id').eq('bitrix_deal_id', dealId).maybeSingle()
    if (!order) continue

    try {
      const { updateDealChecked, FIELD } = await import('@/lib/bitrix-deal')
      await updateDealChecked(dealId, { [FIELD.deliveryDate]: `${to}T03:00:00+03:00` })
    } catch (e) {
      console.error('delivery day push failed:', e instanceof Error ? e.message : e)
    }

    const { data: already } = await service.from('order_events')
      .select('id').eq('order_id', order.id).eq('type', 'delivery_day').limit(1)
    if (already?.length) continue

    await logOrderEvent(service, order.id as string, 'delivery_day',
      { old: from, new: to,
        details: { reason: 'сайт віддав день, період якого вже минув' } },
      { id: '', name: 'Мерчант' })
  }

  if (touched) await broadcastOrderChange(touched, 'sync')

  return result
}

/**
 * Позиції замовлення переписуються цілком.
 *
 * Зіставляти рядок із рядком нема за чим: у Бітріксі в позиції немає свого
 * сталого номера, тільки порядок. Зате склад замовлення там — остання правда,
 * тож просто беремо його таким, як є.
 */
/**
 * Номер товару в Бітріксі → наш товар.
 *
 * Міст між ними — код 1С: у Бітріксі він лежить у XML_ID, у нас у
 * `uid_1c`. Відповідність кешуємо в `bitrix_products`, тож за звичайний
 * прохід мережі не торкаємось зовсім.
 */
async function linkProducts(service: Service, rows: Row[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const ids = [...new Set(rows.map(r => Number(r.PRODUCT_ID)).filter(Boolean))]
  if (!ids.length) return out

  const { data: known } = await service
    .from('bitrix_products').select('uid_1c, product_id').in('product_id', ids)

  const uidByBitrix = new Map(
    (known ?? []).map(k => [Number(k.product_id), k.uid_1c as string]),
  )

  const unknown = ids.filter(id => !uidByBitrix.has(id))
  if (unknown.length) {
    try {
      const found = await bitrix<{ ID: string; NAME: string; XML_ID: string }[]>(
        'crm.product.list',
        { filter: { ID: unknown }, select: ['ID', 'NAME', 'XML_ID'] },
      )
      const fresh = (found ?? []).filter(p => p.XML_ID).map(p => ({
        uid_1c: p.XML_ID, product_id: Number(p.ID), name: p.NAME,
      }))
      for (const p of fresh) uidByBitrix.set(p.product_id, p.uid_1c)
      if (fresh.length) {
        await service.from('bitrix_products').upsert(fresh, { onConflict: 'uid_1c' })
      }
    } catch {
      // Не дізнались — позиція просто лишиться без товару, як було досі
    }
  }

  const uids = [...new Set(uidByBitrix.values())]
  if (!uids.length) return out

  const { data: ours } = await service
    .from('products').select('id, uid_1c').in('uid_1c', uids)

  const byUid = new Map((ours ?? []).map(p => [p.uid_1c as string, p.id as string]))
  for (const [bitrixId, uid] of uidByBitrix) {
    const our = byUid.get(uid)
    if (our) out.set(bitrixId, our)
  }

  return out
}

/**
 * Дописати в угоду артикули, яких у ній немає.
 *
 * Сайт кладе в угоду рядки без номера товару, і 1С бачить порожню
 * номенклатуру: у замовленні №102 за 31 жовтня — п'ять рядків із
 * кількостями й сумою 11 369,40, а назв немає. Комірник не знає, що
 * збирати, і замовлення доводиться набивати руками.
 *
 * Назву ми щойно зіставили з каталогом, а звідти знаємо код 1С і номер
 * товару в Бітріксі. Лишається повернути це в угоду.
 *
 * Обережність тут не зайва: `productrows.set` переписує рядки цілком.
 * Тому чіпаємо тільки ті угоди, де номера товару немає **в жодному**
 * рядку, — себто ні 1С, ні людина їх ще не правили, — і тільки якщо
 * зіставились **усі** рядки. Часткова заміна гірша за відсутню: вона
 * стерла б те, чого ми не зрозуміли.
 */
async function relinkDealRows(
  service: Service,
  dealId: number,
  rows: Row[],
  productIdByRow: (string | null)[],
  unitByRow: string[],
): Promise<boolean> {
  if (!rows.length) return false
  if (rows.some(r => Number(r.PRODUCT_ID) > 0)) return false
  if (productIdByRow.some(id => !id)) return false

  const { data: products } = await service
    .from('products').select('id, uid_1c').in('id', productIdByRow as string[])
  const uidByOur = new Map(
    (products ?? []).filter(p => p.uid_1c).map(p => [p.id as string, p.uid_1c as string]),
  )
  if (uidByOur.size !== new Set(productIdByRow).size) return false

  const { productIds, measureFor } = await import('@/lib/bitrix-deal')
  const bitrixByUid = await productIds(service, [...new Set(uidByOur.values())])

  const linked = rows.map((r, i) => {
    const uid = uidByOur.get(productIdByRow[i] as string)
    return uid ? bitrixByUid.get(uid) ?? null : null
  })
  if (linked.some(id => !id)) return false

  await bitrix('crm.deal.productrows.set', {
    id: dealId,
    rows: rows.map((r, i) => ({
      PRODUCT_ID: linked[i],
      PRODUCT_NAME: r.PRODUCT_NAME,
      PRICE: Number(r.PRICE),
      QUANTITY: Number(r.QUANTITY),
      /*
       * Міру беремо нашу, а не ту, що лежала в рядку.
       *
       * У рядку стоїть «шт» — Бітрікс ставить її всьому, що заведено
       * текстом. Повернути її назад означало б дописати артикул і
       * лишити 20.3 штуки філе там, де 20.3 кілограма. Каталог щойно
       * сказав нам правду, нею й пишемо.
       */
      ...measureFor(unitByRow[i]),
    })),
  })
  return true
}

async function saveRows(
  service: Service, orderId: string, rows: Row[], dealId?: number,
) {
  /**
   * Чи були товари до цього.
   *
   * Сайт створює угоду раніше, ніж додає до неї позиції, тож перший погляд
   * бачить порожнє замовлення й чесно каже «бракує товарів». Коли позиції
   * приїжджають, висновок застаріває — і замовлення має оглянутись заново.
   */
  const { count: before } = await service
    .from('order_items').select('id', { count: 'exact', head: true })
    .eq('order_id', orderId).eq('removed', false)

  if (!rows.length) {
    await service.from('order_items').delete().eq('order_id', orderId).eq('source', 'site')
    if (before) await service.from('orders').update({ auto_done_at: null }).eq('id', orderId)
    return
  }

  if (!before) await service.from('orders').update({ auto_done_at: null }).eq('id', orderId)

  /*
   * Позиція має знати, який це товар, а не лише як він називався.
   *
   * Бітрікс дає свій номер товару, і цього досить, щоб дійти до нашого
   * каталогу: номер → XML_ID (він же код 1С) → наш товар. Поки цього
   * зв'язку не було, аналітика «що найкраще продається» впиралась у
   * рядок із назвою — а назву в CRM правлять, і той самий товар у ній
   * писався трьома способами.
   */
  const ourByBitrix = await linkProducts(service, rows)
  const specFor = await catalogUnits(service, rows, ourByBitrix)

  /*
   * Заміна однією транзакцією.
   *
   * Раніше тут були два кроки — видалити старі рядки, вставити нові, — і
   * між ними замовлення на коротку мить лишалось без позицій. Той, хто
   * читав саме тоді, бачив порожнечу як правду: об'єднання взяло три
   * позиції замість одинадцяти, бо друге замовлення читалось якраз у цю
   * щілину. Тепер назовні видно або старий склад, або новий.
   */
  /* Що з чим зіставилось — потрібне й для рядків, і для повернення в угоду */
  const ourFor = (r: Row) =>
    ourByBitrix.get(Number(r.PRODUCT_ID)) ?? specFor(r).productId ?? null

  await service.rpc('replace_order_items', {
    p_order_id: orderId,
    p_source: 'site',
    p_rows: rows.map((r, i) => ({
      position: i,
      title: r.PRODUCT_NAME,
      bitrix_product_id: Number(r.PRODUCT_ID) || null,
      /*
       * Товар шукаємо і за назвою, коли номера немає.
       *
       * Сайт заводить позиції рядком — без номера товару в Бітріксі.
       * Такий рядок доходить до 1С порожнім полем номенклатури: саме це
       * комірник і бачив у замовленні №102 за 31 жовтня — п'ять рядків
       * із кількостями й сумою 11 369,40, а назв немає. Назва в рядку є
       * завжди, і наш каталог за нею товар знаходить.
       */
      product_id: ourFor(r),
      unit: specFor(r).unit,
      /* Розмір фасовки — щоб оператор міг перемкнути рядок у штуки:
         клієнт на телефоні рахує пачками, а не грамами */
      unit_weight: specFor(r).pack,
      price_per_unit: Number(r.PRICE),
      ordered_qty: Number(r.QUANTITY),
      ordered_total: Math.round(Number(r.PRICE) * Number(r.QUANTITY) * 100) / 100,
    })),
  })

  /* І назад в угоду — щоб 1С побачила номенклатуру, а не порожні поля */
  if (dealId) {
    try {
      await relinkDealRows(service, dealId, rows, rows.map(ourFor),
        rows.map(r => specFor(r).unit))
    } catch (e) {
      // Не вийшло — замовлення від цього не постраждало, спробуємо наступного разу
      console.error('relinkDealRows failed:', e instanceof Error ? e.message : e)
    }
  }
}

/** Замовлення, які ще в роботі — їх варто перепитувати навіть без змін. */
export const isOpenOrder = (status: string | null) =>
  !!status && !CLOSED_STAGES.includes(status)
