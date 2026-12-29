export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { createServiceClient } from '@/lib/supabase/service'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { dealUrl } from '@/lib/bitrix-portal'
import { getCurrentRole } from '@/lib/getRole'
import { currentActor } from '@/lib/order-events'
import { isInProgress } from '@/lib/order-statuses'
import { SITE_PLATFORMS, platformLabel } from '@/lib/order-source'
import StatusSelect from '../StatusSelect'
import WideScroll from '../WideScroll'
import SyncButton from './SyncButton'
import SiteFilters from './SiteFilters'
import { lastCronRun } from '@/lib/cron-log'
import EditButton from './EditButton'
import DeleteButton from './DeleteButton'
import OperatorNote from '../OperatorNote'
import { ANY_SET_FILTER, CALL_LABEL, NOT_HELD_SET_FILTER, SET_PRICE, isSetOrder, setAmount, setPieces, setProductOf, type CallStatus } from '@/lib/order-sets'
import SetPieces from './sets/SetPieces'
import { hasFastDelivery } from '@/lib/delivery-fee'
import { isPickup, PICKUP_POINT } from '@/lib/order-pickup'

/**
 * Замовлення з сайту й телефону.
 *
 * Тут важливе інше, ніж на маркетплейсах: не ТТН і комісія, а куди й коли
 * везти — склад, дата, період. Звідси й колонки, і бланк для комірника
 * поруч із кожним рядком.
 */

const UA_MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
  'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня']

function shortDate(date: string | null) {
  if (!date) return '—'
  const [, m, d] = date.split('-')
  return `${Number(d)} ${UA_MONTHS[Number(m) - 1] ?? ''}`
}

const money = (n: number | null) =>
  (n ?? 0).toLocaleString('uk-UA', { maximumFractionDigits: 0 }) + ' ₴'

interface Row {
  id: string; external_id: string | null; manual_number: number | null
  number_source: string | null; platform: string | null; customer_name: string | null
  customer_phone: string | null; address: string | null; warehouse: string | null
  delivery_zone: string | null; delivery_date: string | null; delivery_slot: string | null
  total: number | null; status: string | null; share_token: string | null
  auto_done_at: string | null; auto_problem: string | null; duplicate_of: string | null
  chat_sent_at: string | null; chat_error: string | null
  bitrix_deal_id: number | null; bitrix_error: string | null
  /** Куди перенесли це замовлення: id нового примірника на іншому дні */
  moved_to_order_id: string | null
  customer_comment: string | null
  /** Позиції рядками — з них видно швидку доставку */
  items: string | null
  /** Нотатка оператора — та сама, що в маркетплейсних замовленнях */
  operator_comment: string | null
  /** courier — наш кур'єр, np — Нова Пошта */
  shipping: string | null
  /** Назва угоди — за нею впізнаємо сети */
  deal_title: string | null
  call_status: string | null
  /** Скільки сетів у заявці, якщо оператор уточнив це в розмові */
  set_pieces: number | null
  /** Оцінка клієнта, якщо він її лишив */
  review?: { rating: number; comment: string | null }[] | null
}

/**
 * Воронка опрацювання.
 *
 * Не те саме, що стадії Бітрікса: там стадія каже, де замовлення в житті, а
 * тут — що з ним має зробити оператор. «Нове» це те, чого система ще не
 * оглянула; «Перевірено» — оглянуте без хиб, із номером ящика й бланком.
 */
const PREORDER = 'ПЕРЕДЗАМОВЛЕННЯ'
const PICKING = 'Комплектується'
/** Спаковано — та сама робота складу, лише на крок далі */
const PACKED = 'Спаковано'
const PROCESSING = 'В обробці'
const CANCELED = 'Скасовано'
/** Виконано — день закінчився, замовлення поїхало */
const DONE = 'Виконано'

/**
 * Етапи опрацювання — те, що оператор має зробити далі.
 *
 * Не стадії Бітрікса: там стадія каже, де замовлення в житті. Тут кожен
 * етап — питання «чи зроблено з ним те, що мало бути зроблено», і
 * замовлення стоїть рівно в одному з них.
 *
 * «Нове» — щойно приїхало й ще не оглянуте.
 * «Перевірено» — оглянуте без хиб: номер ящика є, зона й поля на місці.
 *   Чекає, поки його відправлять на комплектацію.
 * «Потребує уваги» — оглянуте, але чогось бракує; що саме, написано в рядку.
 * «Комплектується» — переведене й бланк уже в чаті складу.
 * «Виконані» — день закрито. Проставляється щоночі, але перевести можна
 *   й раніше руками, якщо замовлення вже доїхало.
 */
/**
 * Нова Пошта живе лише у своїй вкладці.
 *
 * Посилка не належить дню так, як належить ящик у фургоні: її не везуть
 * за адресою о третій, її віддають на відділення, і день у ній — це
 * радше домовленість, яку ще двічі посунуть. Поки такі замовлення
 * розходились по чергах дня, вони й губились: сьогодні в «Нових»,
 * завтра ніде, а після першої ж правки — у дні, якого оператор на
 * екрані не тримав.
 *
 * Тож хоч із датою, хоч без — поки замовлення відкрите, воно стоїть в
 * одному місці, де його видно з будь-якого дня й звідки його можна
 * переносити.
 */
const isNp = (o: Row) => o.shipping === 'np'

/**
 * Швидка доставка (Glovo / Uklon) — теж своя вкладка, як Нова Пошта.
 *
 * Її везе не наш кур'єр і не за слотом дня: оператор передає замовлення
 * службі, а клієнт заплатив за це окремо. У звичайних чергах вона б
 * загубилась серед ящиків для фургона.
 */
const isFast = (o: Row) => hasFastDelivery(o.items)

const FUNNEL: { key: string; label: string; match: (o: Row) => boolean }[] = [
  {
    key: 'new', label: 'Нові',
    match: o => o.status === PROCESSING && !o.auto_done_at && !isNp(o) && !isFast(o),
  },
  {
    key: 'checked', label: 'Перевірено',
    match: o => o.status === PROCESSING && !!o.auto_done_at && !o.auto_problem
      && o.manual_number != null && !isNp(o) && !isFast(o),
  },
  {
    /**
     * Хиба важить, лише поки замовлення ще в обробці.
     *
     * Щойно людина перевела його далі — вона подивилась на нього сама й
     * вирішила, що воно готове. Наші зауваження після цього вже не про те
     * замовлення, яке поїхало.
     */
    key: 'problem', label: 'Потребує уваги',
    match: o => !!o.auto_problem && !isNp(o) && !isFast(o)
      && (o.status === PROCESSING || o.status === PREORDER),
  },
  {
    key: 'preorder', label: 'Передзамовлення',
    match: o => o.status === PREORDER && !isNp(o) && !isFast(o),
  },
  {
    /**
     * Сети — своя черга від початку до кінця.
     *
     * Заявка на сет не схожа на замовлення дня нічим: позицій у ній
     * немає, день з клієнтом домовляє оператор, а везуть їх усі в один
     * вечір. Поки підтверджені сети ставали в чергу свого дня, вони
     * розбавляли її шістдесятьма рядками без товарів — і складу було
     * незрозуміло, що з них збирати.
     *
     * Тут вони всі: і ті, кого ще обдзвонюють, і сплановані, і вже
     * зібрані. День у рядку видно, і він не залежить від дня на
     * екрані — сети планують наперед, на Святвечір і Новий рік.
     */
    key: 'sets', label: '🎄 Сети', match: isSetOrder,
  },
  {
    key: 'picking', label: 'Комплектується',
    match: o => (o.status === PICKING || o.status === PACKED) && !isNp(o) && !isFast(o),
  },
  {
    /**
     * Уся Нова Пошта, поки вона відкрита.
     *
     * Раніше тут стояли тільки ті, кому ще не проставили день: щойно
     * день з'являвся, замовлення йшло в чергу того дня — і зникало з
     * очей, бо на екрані стояв інший. Тепер черга тримає їх усі, з
     * датою й без: день у ній видно в рядку, і перенести його можна не
     * шукаючи замовлення по днях.
     */
    key: 'np', label: 'Нова Пошта',
    match: o => isNp(o) && o.status !== CANCELED && o.status !== DONE,
  },
  {
    key: 'fast', label: 'Швидка доставка',
    match: o => isFast(o) && !isNp(o) && o.status !== CANCELED && o.status !== DONE,
  },
  { key: 'done', label: 'Виконані', match: o => o.status === DONE },
  { key: 'canceled', label: 'Скасовано', match: o => o.status === CANCELED },
  { key: 'all', label: 'Усі', match: () => true },
]

export default async function SiteOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string; stage?: string; page?: string
    wh?: string; slot?: string; src?: string; q?: string; period?: string
    /** День у вкладці сетів: дата, `none` — без дня, `canceled` — скасовані */
    setday?: string
  }>
}) {
  const [role, me] = await Promise.all([getCurrentRole(), currentActor()])
  const readOnly = role === 'viewer'
  /* Хто дивиться список: поруч із чужою відкритою карткою стане його ім'я */
  const {
    date: dateParam, page: pageParam, stage = 'new', wh = '', slot = '', src = '', q = '', period = '',
    setday = '',
  } = await searchParams

  // За замовчуванням — сьогодні: саме сьогоднішні замовлення возять
  const date = dateParam || new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })

  /*
   * День чи місяць.
   *
   * День лишається тим, що відкривається саме: возять сьогоднішнє. Але
   * клієнт телефонує не «по вівторку», а «ви мені возили» — і шукати його
   * в одному дні означає не знайти. Тому пошук сам розширює огляд на
   * місяць: порожній результат у межах дня брехав би, що замовлення немає.
   */
  /*
   * Горизонт черги огляду — від сьогоднішньої київської дати.
   *
   * Рахуємо з дати, а не з «тридцяти шести годин тому»: друге — звичайний
   * виклик годинника посеред рендера, і React справедливо вважає це
   * нечистим. Доба з половиною назад від сьогодні — це позавчора.
   */
  const horizon = (() => {
    const d = new Date(`${date}T12:00:00`)
    d.setDate(d.getDate() - 2)
    return d.toLocaleDateString('en-CA')
  })()

  /* Докуди назад показувати непризначені НП-замовлення */
  const npHorizon = (() => {
    const d = new Date(`${date}T12:00:00`)
    d.setMonth(d.getMonth() - 2)
    return d.toLocaleDateString('en-CA')
  })()

  const monthly = period === 'month' || q.trim().length > 0
  const monthStart = `${date.slice(0, 7)}-01`
  const monthEnd = (() => {
    const d = new Date(`${monthStart}T12:00:00`)
    d.setMonth(d.getMonth() + 1)
    d.setDate(0)
    return d.toLocaleDateString('en-CA')
  })()

  const supabase = createServiceClient()

  const COLUMNS = 'id, external_id, manual_number, number_source, platform, order_date, customer_name, customer_phone, address, warehouse, delivery_zone, delivery_date, delivery_slot, total, status, share_token, auto_done_at, auto_problem, duplicate_of, chat_sent_at, chat_error, bitrix_deal_id, bitrix_error, moved_to_order_id, customer_comment, operator_comment, shipping, deal_title, items, call_status, set_pieces, review:order_reviews(rating, comment)'

  const pager = <T,>(q: unknown) => q as unknown as {
    range: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>
  }

  /*
   * Усе, що не залежить одне від одного, — одним заходом.
   *
   * Запитів тут сім, і раніше вони йшли низкою: кожен чекав на
   * попередній, хоч жодному з них попередній не потрібен. Перемикання
   * фільтра коштувало семи подорожей до бази поспіль — і саме це було
   * видно як затримку.
   */
  const [lastSync, queuedRes, nowCheckingRes, zonesRes, dated, undated, dayless, setRows] =
    await Promise.all([
    lastCronRun(supabase, 'bitrix-sync'),

    supabase.from('orders')
      .select('id', { count: 'exact', head: true })
      .in('platform', [...SITE_PLATFORMS]).is('auto_done_at', null)
      // Той самий горизонт, що й в огляду: старе в черзі не рахуємо
      .gte('delivery_date', horizon)
      .not('status', 'in', '("Виконано","Скасовано","Повернено","Не вдалося")')
      // Огляд їх не бере — і в черзі огляду їх не рахуємо
      .or(NOT_HELD_SET_FILTER),

    supabase.from('app_settings').select('value').eq('key', 'autopilot_now').maybeSingle(),

    supabase.from('delivery_zones').select('warehouse'),

    /*
     * День читаємо одним запитом, місяць — сторінками.
     *
     * PostgREST віддає щонайбільше тисячу рядків і мовчки обрізає решту,
     * тож місяць без сторінок був би неповним. Але в дні замовлень
     * десятки, і ганяти заради них чотири паралельні запити — це платити
     * за місяць щоразу, коли дивишся день.
     */
    monthly
      ? fetchAllRows<Row>(() => pager<Row>(
          supabase.from('orders').select(COLUMNS)
            .in('platform', [...SITE_PLATFORMS])
            .gte('delivery_date', monthStart).lte('delivery_date', monthEnd)
            .order('delivery_date', { ascending: false })
            .order('created_at', { ascending: false })), 1000, 2)
      : supabase.from('orders').select(COLUMNS)
          .in('platform', [...SITE_PLATFORMS])
          .eq('delivery_date', date)
          .order('created_at', { ascending: false })
          .limit(1000)
          .then(r => (r.data ?? []) as unknown as Row[]),

    /*
     * Замовлення без дати доставки теж мають бути видимі.
     *
     * Поки дата порожня, замовлення не належить жодному дню — і в списку
     * по днях його немає взагалі. Саме так півсотні замовлень пролежали
     * непоміченими: вони були в базі, але питати про них було нічим. За
     * місяць беремо їх за днем створення, бо іншої дати в них немає.
     */
    monthly
      ? supabase.from('orders').select(COLUMNS)
          .in('platform', [...SITE_PLATFORMS])
          .is('delivery_date', null)
          .gte('order_date', monthStart).lte('order_date', monthEnd)
          .order('order_date', { ascending: false })
          .limit(1000)
          .then(r => (r.data ?? []) as unknown as Row[])
      : Promise.resolve([] as Row[]),

    /*
     * Замовлення без дня видно завжди, хоч який день обрано.
     *
     * У них дати немає зовсім, тож «показати їх у дні» нема як: вони не
     * належать жодному. А чекати на них не можна — клієнт уже заплатив.
     * Тому вони приїжджають у список за будь-якого фільтра дня.
     *
     * Довго це стосувалось лише Нової Пошти — і решта дірку в дні
     * провалювалась мовчки. Курʼєрське замовлення, якому Бітрікс не дав
     * дати (чи забрав її назад на наступному проході), не було видно ні
     * в «Усіх», ні у своїй стадії: знайти його можна було самим лише
     * пошуком, бо пошук дивиться за місяць. Три жовтневі так і лежать —
     * одне з них «Комплектується» з 16 жовтня.
     *
     * Горизонт у два місяці: глибше лежить те, з чим має розбиратись
     * людина, а не список.
     */
    supabase.from('orders').select(COLUMNS)
      .in('platform', [...SITE_PLATFORMS])
      /* Без дня — або Нова Пошта: і ті, і ті не належать дню на екрані */
      .or('delivery_date.is.null,shipping.eq.np')
      .gte('order_date', npHorizon)
      .not('status', 'in', '("Виконано","Скасовано","Повернено","Не вдалося")')
      .order('order_date', { ascending: false })
      .limit(500)
      .then(r => (r.data ?? []) as unknown as Row[]),

    /*
     * Сети — окремим запитом, бо вони не належать дню на екрані.
     *
     * Їх замовляють за тиждень-два наперед і везуть двома вечорами, а
     * дивляться на них щодня: кого обдзвонити, кому проставити склад,
     * що вже пішло на комплектацію. Прив'язати цю вкладку до дня
     * означало б щоразу згадувати, якого числа Святвечір.
     *
     * Спершу ті, кому дня ще не проставили: саме їх і треба планувати.
     */
    supabase.from('orders').select(COLUMNS)
      .in('platform', [...SITE_PLATFORMS])
      .or(ANY_SET_FILTER)
      .order('delivery_date', { ascending: true, nullsFirst: true })
      .order('created_at', { ascending: false })
      .limit(1000)
      .then(r => (r.data ?? []) as unknown as Row[]),
  ])

  const queued = queuedRes.count
  const nowChecking = nowCheckingRes.data
  const warehouses = [...new Set((zonesRes.data ?? []).map(z => z.warehouse as string))].sort()

  const seenIds = new Set([...dated, ...undated].map(o => o.id))
  /*
   * Сети живуть у своїй вкладці й у чергах дня не показуються.
   *
   * Доти так було лише з непідтвердженими: їхня дата — заглушка форми
   * сайту, а не день доставки. Але й підтверджений сет у черзі дня
   * лише заважає: він без позицій, зі своєю ціною й зі своїм вечором,
   * і складу серед звичайних ящиків його не відрізнити.
   */
  const inScope = [...dated, ...undated,
    ...dayless.filter(o => !seenIds.has(o.id))].filter(o => !isSetOrder(o))

  /*
   * Зріз дня: склад, період, джерело, пошук.
   *
   * Лічильники на вкладках рахуються вже по зрізу, а не по всьому дню.
   * Інакше вийшло б, що обрано «Панська Гора», а на вкладці стоїть
   * тридцять — і незрозуміло, тридцять чого.
   */
  const needle = q.trim().toLowerCase()
  const narrow = (o: Row) =>
    (!wh || o.warehouse === wh)
    && (!slot || o.delivery_slot === slot)
    && (!src || o.platform === src)
    && (!needle || [o.customer_name, o.customer_phone, o.address, o.external_id,
      o.bitrix_deal_id != null ? String(o.bitrix_deal_id) : null,
      o.manual_number != null ? `№${o.manual_number}` : null]
      .some(v => (v ?? '').toLowerCase().includes(needle)))

  const scoped = inScope.filter(narrow)
  /* Сети фільтруються так само — склад, пошук, — але не днем */
  const scopedSets = setRows.filter(narrow)

  /*
   * Скасовані сети — окремо від решти.
   *
   * Їх десятки, вони нікуди не їдуть і нічого не важать для дня, а в
   * спільному списку стоять між тими, які везуть, і заважають рахувати
   * очима. Тож у день вони не потрапляють зовсім — для них свій вибір.
   */
  const setsCanceled = scopedSets.filter(o => o.status === CANCELED || o.call_status === 'declined')
  const setsLive = scopedSets.filter(o => !setsCanceled.includes(o))

  /** День сету — лише погоджений; у решти в полі заглушка форми сайту */
  const dayOf = (o: Row) =>
    o.call_status === 'confirmed' && o.delivery_date ? o.delivery_date : ''

  const setsPicked = setday === 'canceled'
    ? setsCanceled
    : setday === 'none'
      ? setsLive.filter(o => !dayOf(o))
      : setday
        ? setsLive.filter(o => dayOf(o) === setday)
        : setsLive

  /*
   * «Усі» — це все цього дня, а не все взагалі.
   *
   * Нову Пошту й замовлення без дня ми навмисне показуємо з будь-якого
   * дня: інакше вони губляться, і саме так півсотні пролежали
   * непоміченими. Але в тих із них, хто день таки має, день свій: у
   * «Усіх» на 24 грудня стояли посилки, підписані 23 грудня, і це
   * читалось як помилка дня.
   *
   * Тож чужий день у денну купу не йде. Свою вкладку — «Нова Пошта»,
   * «Швидка доставка» — він не покидає: там день у рядку видно, і
   * звідти замовлення нікуди не дінеться.
   */
  const strayDay = new Set(dayless
    .filter(o => !seenIds.has(o.id) && o.delivery_date)
    .map(o => o.id))
  const fits = (f: { key: string }, o: Row) =>
    f.key !== 'all' || !strayDay.has(o.id)

  const tabs = FUNNEL.map(f => ({
    key: f.key, label: f.label,
    count: f.key === 'sets'
      ? setsLive.length
      : scoped.filter(o => f.match(o) && fits(f, o)).length,
  }))

  const matcher = FUNNEL.find(f => f.key === stage) ?? FUNNEL[0]
  const orders = matcher.key === 'sets'
    ? setsPicked
    : scoped.filter(o => matcher.match(o) && fits(matcher, o))
  const pageCount = Math.max(1, Math.ceil(orders.length / 50))
  const page = Math.min(pageCount, Math.max(1, Number(pageParam) || 1))
  const visibleOrders = orders.slice((page - 1) * 50, page * 50)
  /*
   * Перенесення — те, що видно лише з обох боків.
   *
   * Перенесене замовлення живе двома рядками: скасованим на старий день
   * і новим на новий. Поодинці кожен з них виглядає або безпричинним
   * скасуванням, або замовленням нізвідки, і саме це бачив оператор:
   * «в мерчанті не відображає, що перенесено з 21.12».
   *
   * Другий бік пари в цей день не потрапляє — він в іншому дні, — тож
   * питаємо про нього окремо, і лише про те, що зараз на екрані.
   */
  const shown = visibleOrders.map(o => o.id)
  const targets = visibleOrders
    .map(o => o.moved_to_order_id).filter(Boolean) as string[]

  const [cameFrom, wentTo] = await Promise.all([
    shown.length
      ? supabase.from('orders')
        .select('id, delivery_date, manual_number, moved_to_order_id')
        .in('moved_to_order_id', shown)
      : Promise.resolve({ data: [] as never[] }),
    targets.length
      ? supabase.from('orders')
        .select('id, delivery_date, manual_number')
        .in('id', targets)
      : Promise.resolve({ data: [] as never[] }),
  ])

  type Side = { delivery_date: string | null; manual_number: number | null }
  const movedFrom = new Map<string, Side>()
  for (const r of (cameFrom.data ?? []) as unknown as (Side & { moved_to_order_id: string })[]) {
    movedFrom.set(r.moved_to_order_id, r)
  }
  const movedTo = new Map<string, Side>()
  for (const r of (wentTo.data ?? []) as unknown as (Side & { id: string })[]) {
    movedTo.set(r.id, r)
  }

  /** «2026-12-21» → «21.12» */
  const shortDay = (d: string | null | undefined) =>
    d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '—'

  const pageHref = (next: number) => '?' + new URLSearchParams({
    date, stage, wh, slot, src, q, period, page: String(next),
  })

  const active = scoped.filter(o => isInProgress(o.status))

  // Пропонуємо лише те, що цього дня справді є: порожній варіант у списку
  // обіцяє замовлення, яких немає
  const slotsToday = [...new Set(inScope.map(o => o.delivery_slot).filter(Boolean))].sort() as string[]
  const warehousesToday = [...new Set(inScope.map(o => o.warehouse).filter(Boolean))].sort() as string[]

  /*
   * Підсумок зрізу — по тому, що видно.
   *
   * Рахуємо не весь місяць, а відфільтроване: якщо обрано склад, число
   * має відповідати тому, що під ним у таблиці. Скасовані в суму не
   * йдуть — грошей за ними немає.
   */
  /*
   * Розбіжності, які видно лише поруч.
   *
   * Одне замовлення про себе нічого дивного не каже: номер як номер,
   * сума як сума. Але два замовлення одного дня під одним номером — це
   * два ящики, які на складі не розрізнити, а той самий телефон на ту
   * саму дату — це найчастіше одне замовлення, заведене двічі.
   */
  const byNumber = new Map<string, number>()
  const byPerson = new Map<string, number>()
  for (const o of inScope) {
    if (o.status === 'Скасовано') continue
    if (o.manual_number != null && o.delivery_date) {
      const key = `${o.delivery_date}|${o.manual_number}`
      byNumber.set(key, (byNumber.get(key) ?? 0) + 1)
    }
    const phone = (o.customer_phone ?? '').replace(/\D/g, '').slice(-9)
    if (phone && o.delivery_date) {
      const key = `${o.delivery_date}|${phone}`
      byPerson.set(key, (byPerson.get(key) ?? 0) + 1)
    }
  }

  const sharesNumber = (o: Row) =>
    o.status !== 'Скасовано' && o.manual_number != null && o.delivery_date
    && (byNumber.get(`${o.delivery_date}|${o.manual_number}`) ?? 0) > 1

  const sharesPerson = (o: Row) => {
    const phone = (o.customer_phone ?? '').replace(/\D/g, '').slice(-9)
    return o.status !== 'Скасовано' && !!phone && !!o.delivery_date
      && (byPerson.get(`${o.delivery_date}|${phone}`) ?? 0) > 1
  }

  /*
   * Сума сету — з прайсу, а не з поля угоди.
   *
   * Бітрікс у цій воронці суму через API не рахує: у підтверджених
   * заявках там нуль, і список показував «0 ₴» навпроти кожної.
   */
  const sumOf = (o: Row) => isSetOrder(o) ? setAmount(o) : Number(o.total ?? 0)

  /*
   * Сети по днях — те, заради чого вкладку й дивляться.
   *
   * Їх везуть двома вечорами, і питання щоразу одне: скільки на
   * Святвечір, скільки на Новий рік і хто ще без дня. День беремо
   * лише в підтверджених: у решти в полі стоїть «завтра», яке
   * поставила форма сайту, а не те, про що домовились із клієнтом.
   */
  const setDays = (() => {
    const byDay = new Map<string, { orders: number; pieces: number }>()
    for (const o of setsLive) {
      const key = dayOf(o)
      const acc = byDay.get(key) ?? { orders: 0, pieces: 0 }
      acc.orders++
      acc.pieces += setPieces(o)
      byDay.set(key, acc)
    }
    return [...byDay].sort(([a], [b]) => (a || '9999').localeCompare(b || '9999'))
  })()

  /** Посилання на той самий список, але іншим днем — решта відбору лишається */
  const setDayHref = (value: string) => {
    const params = new URLSearchParams({ stage: 'sets' })
    for (const [k, v] of Object.entries({ wh, slot, src, q, date: dateParam ?? '' })) {
      if (v) params.set(k, v)
    }
    if (value) params.set('setday', value)
    return `/orders/site?${params}`
  }

  const live = scoped.filter(o => o.status !== 'Скасовано')
  const summary = {
    orders: scoped.length,
    sum: live.reduce((acc, o) => acc + Number(o.total ?? 0), 0),
    done: scoped.filter(o => o.status === 'Виконано').length,
    canceled: scoped.length - live.length,
    days: new Set(scoped.map(o => o.delivery_date)).size,
  }
  /*
   * Середній чек рахуємо лише по тому, у чому є гроші.
   *
   * Частина угод приходить із 1С зовсім без позицій і з сумою 0 ₴ — це
   * не безкоштовні замовлення, а дані, яких ще немає. У середньому вони
   * тягнуть його вниз і кажуть неправду про день.
   */
  const paid = live.filter(o => Number(o.total ?? 0) > 0)
  const avg = paid.length ? summary.sum / paid.length : 0
  const monthLabel = new Date(`${monthStart}T12:00:00`)
    .toLocaleDateString('uk-UA', { month: 'long', year: 'numeric' })

  return (
    <div className="bg-zinc-950 text-white space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">Замовлення (Сайт)</h1>
          <p className="text-zinc-400 text-sm mt-0.5">
            Сайт і телефон — склад, період доставки, бланк для комірника
          </p>
        </div>
        <div className="flex items-start gap-2 flex-wrap">
          <SyncButton
            last={lastSync?.ran_at ?? null}
            queued={queued ?? 0}
            checking={(nowChecking?.value as { external_id?: string; customer?: string; at?: string } | null) ?? null}
          />
          <Link
            href={`/orders/numbers?date=${date}`}
            className="bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-sm inline-flex
                       items-center px-3 h-11 lg:h-auto lg:py-2 rounded-lg transition-colors"
          >
            Номери
          </Link>
          <Link
            href="/orders/manual"
            className="bg-red-600 hover:bg-red-500 text-white text-sm font-medium inline-flex
                       items-center px-4 h-11 lg:h-auto lg:py-2 rounded-lg transition-colors"
          >
            + Нове замовлення
          </Link>
        </div>
      </div>

      <SiteFilters
        date={date}
        stage={matcher.key}
        tabs={tabs}
        warehouses={warehousesToday}
        slots={slotsToday}
        picked={{ wh, slot, src, q }}
        total={inScope.length}
        monthly={monthly}
        monthLabel={monthLabel}
        forcedBySearch={!!q.trim() && period !== 'month'}
      />

      {/* Підсумок місяця — над таблицею, бо за місяць дивляться на числа,
          а не на рядки */}
      {monthly && (
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 px-4 py-3
                        flex flex-wrap gap-x-8 gap-y-2">
          {[
            ['Замовлень', summary.orders.toLocaleString('uk-UA')],
            ['Сума', money(summary.sum)],
            ['Середній чек', money(avg)],
            ['Виконано', summary.done.toLocaleString('uk-UA')],
            ['Скасовано', summary.canceled.toLocaleString('uk-UA')],
            ['Днів із доставкою', summary.days.toLocaleString('uk-UA')],
            ['Без товарів', (live.length - paid.length).toLocaleString('uk-UA')],
          ].map(([label, value]) => (
            <div key={label}>
              <div className="text-zinc-500 text-xs">{label}</div>
              <div className="text-white text-lg font-semibold tabular-nums">{value}</div>
            </div>
          ))}
        </div>
      )}

      {/*
        * Дні — не підсумок, а вибір.
        *
        * Сети везуть кількома вечорами, і дивляться на них по одному
        * дню: скільки на Святвечір, скільки на Новий рік. Числа тут
        * ті самі, що й були, але кожне відкриває свій день.
        */}
      {matcher.key === 'sets' && (setDays.length > 0 || setsCanceled.length > 0) && (
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 px-4 py-3
                        flex flex-wrap gap-x-3 gap-y-2">
          <Link href={setDayHref('')}
            className={`px-3 py-1.5 rounded-lg border ${!setday
              ? 'bg-zinc-800 border-zinc-600 text-white'
              : 'border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700'}`}>
            <div className="text-xs opacity-70">усі дні</div>
            <div className="text-lg font-semibold tabular-nums">
              {setsLive.reduce((n, o) => n + setPieces(o), 0)}
              <span className="text-sm font-normal opacity-60"> сетів</span>
            </div>
          </Link>

          {setDays.map(([day, n]) => (
            <Link key={day || 'none'} href={setDayHref(day || 'none')}
              className={`px-3 py-1.5 rounded-lg border ${setday === (day || 'none')
                ? 'bg-zinc-800 border-zinc-600 text-white'
                : 'border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700'}`}>
              <div className={`text-xs ${day ? 'opacity-70' : 'text-amber-500'}`}>
                {day ? shortDate(day) : 'день не узгоджено'}
              </div>
              <div className="text-lg font-semibold tabular-nums">
                {n.pieces}
                <span className="text-sm font-normal opacity-60"> сетів · {n.orders} заявок</span>
              </div>
            </Link>
          ))}

          {setsCanceled.length > 0 && (
            <Link href={setDayHref('canceled')}
              className={`px-3 py-1.5 rounded-lg border ${setday === 'canceled'
                ? 'bg-zinc-800 border-zinc-600 text-white'
                : 'border-zinc-800 text-zinc-500 hover:text-zinc-300 hover:border-zinc-700'}`}>
              <div className="text-xs opacity-70">скасовані</div>
              <div className="text-lg font-semibold tabular-nums">
                {setsCanceled.length}
                <span className="text-sm font-normal opacity-60"> заявок</span>
              </div>
            </Link>
          )}
        </div>
      )}

      <div className="bg-zinc-900 rounded-xl border border-zinc-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-300">
            {matcher.label} <span className="ml-1 text-zinc-500">({orders.length})</span>
            <span className="ml-2 text-zinc-600 font-normal">
              {/* Сети не належать дню на екрані — і підпис не має обіцяти,
                  що це вибірка цього дня */}
              {matcher.key === 'sets'
                ? setday === 'canceled'
                  ? 'скасовані'
                  : setday === 'none'
                    ? 'без узгодженого дня'
                    : setday ? `на ${shortDate(setday)}` : 'усі дні'
                : monthly
                  ? `за ${monthLabel}`
                  : `на ${date.split('-').reverse().slice(0, 2).join('.')}`}
              {matcher.key === 'sets'
                ? ` · ${orders.reduce((n, o) => n
                    + (o.status === CANCELED || o.call_status === 'declined'
                      ? 0 : setPieces(o)), 0)} сетів`
                : ` · у роботі ${active.length}`}
            </span>
            {matcher.key === 'sets' && (
              <Link href="/orders/site/sets"
                className="ml-3 text-red-400 hover:text-red-300 font-normal">
                обдзвін →
              </Link>
            )}
          </h2>
        </div>
        {/*
          * Телефон і стіл — різні екрани, не той самий у масштабі.
          *
          * Одинадцять колонок на 375 пікселів не влазять ніяк: таблиця
          * їде вбік, і щоб побачити суму чи статус, треба тягнути її
          * пальцем, загубивши з очей, у чиєму рядку ти був. На складі й
          * у дорозі дивляться саме з телефона, тож там замовлення —
          * картка: усе про одне замовлення на одному екрані.
          */}
        <div className="lg:hidden divide-y divide-zinc-800/60">
          {orders.length === 0 ? (
            <div className="text-center py-10 text-zinc-500 text-sm">
              {monthly ? 'За цей місяць тут порожньо' : 'На цю дату тут порожньо'}
            </div>
          ) : visibleOrders.map(o => (
            <div key={o.id} className="p-3 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-white font-semibold">
                    {o.manual_number ? `№${o.manual_number}` : o.external_id || '—'}
                    <span className="ml-2 text-xs font-normal text-zinc-500">
                      {platformLabel(o.platform)}
                    </span>
                    {hasFastDelivery(o.items) && (
                      /* Glovo / Uklon: клієнт заплатив за швидку доставку окремо */
                      <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded
                                       bg-amber-950 text-amber-300 align-middle">⚡ Швидка</span>
                    )}
                    {o.shipping === 'np' && (
                      /* Посилку пакують інакше, ніж ящик у фургон — це
                         має бути видно з першого погляду, а не з адреси */
                      <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded
                                       bg-sky-950 text-sky-400 align-middle">НП</span>
                    )}
                    {isPickup(o.address) && (
                      /* Самовивіз: адреса в такому замовленні — наша ж
                         торгова точка, і без позначки воно стоїть у черзі
                         дня як звичайна доставка */
                      <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded
                                       bg-emerald-950 text-emerald-300 align-middle">🏪 Самовивіз</span>
                    )}
                  </div>
                  <div className="text-zinc-400 text-xs mt-0.5">
                    {shortDate(o.delivery_date)}
                    {o.delivery_slot && ` · ${o.delivery_slot}`}
                    {o.warehouse && ` · ${o.warehouse}`}
                  </div>
                </div>
                <div className="text-white tabular-nums whitespace-nowrap font-semibold text-right">
                  {isSetOrder(o) ? (
                    <SetPieces id={o.id} pieces={setPieces(o)} amount={setAmount(o)}
                      price={SET_PRICE[setProductOf(o.deal_title) ?? ''] ?? 0}
                      edited={o.set_pieces != null} readOnly={readOnly} />
                  ) : money(sumOf(o))}
                </div>
              </div>

              <div className="text-sm text-zinc-200">{o.customer_name || '—'}</div>

              {/* Телефон набирається дотиком: на складі дзвонять із того
                  самого екрана, на якому дивляться замовлення */}
              {o.customer_phone && (
                <a href={`tel:${o.customer_phone.replace(/[^\d+]/g, '')}`}
                  className="text-red-400 text-sm inline-flex items-center h-11">
                  {o.customer_phone}
                </a>
              )}

              <div className="text-zinc-400 text-xs">{o.address || '—'}</div>

              {o.customer_comment && (
                /* Червоним — щоб не змішувалось із нашими зауваженнями.
                   Помаранчеве в цьому рядку наше: «бракує складу»,
                   «зона приблизна». А це — слова покупця, і зробити їх
                   треба, а не взяти до відома */
                <div className="text-red-300 text-xs border-l-2 border-red-500 pl-2
                                whitespace-pre-wrap break-words">
                  {o.customer_comment}
                </div>
              )}

              <OperatorNote orderId={o.id} initial={o.operator_comment} readOnly={readOnly} />

              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {o.auto_problem && (
                  <span className="text-amber-500">⚠ бракує: {o.auto_problem}</span>
                )}
                {o.bitrix_error && <span className="text-red-400">⚠ {o.bitrix_error}</span>}
                {sharesNumber(o) && <span className="text-red-400">⚠ номер зайнято двічі</span>}
                {!o.delivery_date && (o.shipping === 'np'
                  ? <span className="text-sky-400">дату проставить оператор</span>
                  : <span className="text-amber-500">⚠ немає дати доставки</span>)}
                {!o.chat_sent_at && o.chat_error && <span className="text-red-400">⚠ {o.chat_error}</span>}
                {o.chat_sent_at && <span className="text-emerald-600">бланк у чаті</span>}
              </div>

              {/*
                * Дії — у два рядки, і кожна по сорок чотири пікселі.
                *
                * В один рядок вони не вміщаються: на 375 пікселях селект
                * статусу стискався до двадцяти восьми, і вибрати в ньому
                * щось пальцем було неможливо. Тепер статус і бланк —
                * зверху, решта дій — під ними на всю ширину.
                *
                * Висота задається самим кнопкам, а не обгортці. Обгортка
                * на сорок чотири пікселі нічого не дає: натискають
                * кнопку, а вона всередині лишалась шістнадцять
                * пікселів заввишки — смужка, у яку з ходу не влучиш.
                */}
              <div className="flex items-center gap-2 pt-1">
                <div className="flex-1 min-w-0 [&_select]:w-full [&_select]:h-11 [&_select]:text-sm">
                  <StatusSelect
                    id={o.id}
                    platform={o.platform}
                    externalId={o.external_id}
                    status={o.status}
                    disabled={readOnly}
                  />
                </div>
                {o.share_token && (
                  <a href={`/zamovlennya/${o.share_token}`} target="_blank" rel="noreferrer"
                    className="flex items-center h-11 px-3 rounded-lg bg-zinc-800/60
                               text-zinc-300 text-xs whitespace-nowrap">
                    Бланк ↗
                  </a>
                )}
              </div>
              <div className="flex items-center gap-2
                              [&_button]:h-11 [&_button]:px-3 [&_button]:rounded-lg
                              [&_button]:bg-zinc-800/60 [&_button]:text-sm">
                <EditButton id={o.id} warehouses={warehouses} recheck={!!o.auto_problem}
                  twin={!!o.duplicate_of} me={me} />
              </div>
            </div>
          ))}
        </div>

        <div className="hidden lg:block">
        <WideScroll>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-500 text-xs">
                <th className="text-left px-3 py-2 whitespace-nowrap">Номер</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Коментар оператора</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Джерело</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Доставка</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Склад</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Клієнт</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Телефон</th>
                <th className="text-left px-3 py-2">Адреса</th>
                <th className="text-right px-3 py-2 whitespace-nowrap">Сума</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Статус</th>
                <th className="px-3 py-2"></th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {orders.length === 0 ? (
                <tr>
                  <td colSpan={12} className="text-center py-12 text-zinc-500">
                    {monthly ? 'За цей місяць тут порожньо' : 'На цю дату тут порожньо'} —{' '}
                    <Link href="/orders/manual" className="text-red-400 hover:text-red-300">
                      створити замовлення
                    </Link>
                  </td>
                </tr>
              ) : visibleOrders.map(o => (
                <tr key={o.id} className="border-b border-zinc-800/60 last:border-0 align-top">
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className="text-white">
                      {o.manual_number ? `№${o.manual_number}` : o.external_id || '—'}
                    </span>
                    {o.number_source === 'local' && (
                      <span className="block text-amber-500 text-xs"
                        title="Вільних номерів у журналі не лишилось — число видано по порядку">
                        понад журнал
                      </span>
                    )}
                    {isSetOrder(o) && (
                      /* Для сету день важить рівно стільки, скільки
                         важить дзвінок: доти в полі стоїть «завтра»,
                         яке поставила форма сайту */
                      <span className={`block text-xs ${o.call_status === 'confirmed'
                        ? 'text-emerald-500'
                        : o.call_status === 'declined' ? 'text-red-400' : 'text-amber-500'}`}>
                        {o.call_status
                          ? CALL_LABEL[o.call_status as CallStatus]
                          : 'не дзвонили'}
                      </span>
                    )}
                    {!o.chat_sent_at && o.chat_error && <span className="block text-red-400 text-xs">⚠ {o.chat_error}</span>}
                    {o.chat_sent_at && (
                      <span className="block text-emerald-600 text-xs" title="Бланк надіслано в чат складу">
                        бланк у чаті
                      </span>
                    )}
                    {!o.auto_done_at && !o.auto_problem && (
                      <span className="block text-zinc-600 text-xs">не оглянуто</span>
                    )}
                    {/* Угода — там, де на неї дивляться. Без контакту вона
                        зветься «Угода #200596», і в CRM її не знайти ні за
                        прізвищем, ні за телефоном; посилання знімає пошук */}
                    {o.bitrix_deal_id ? (
                      <a
                        href={dealUrl(o.bitrix_deal_id) ?? '#'}
                        target="_blank"
                        rel="noreferrer"
                        className="block text-zinc-500 hover:text-zinc-300 text-xs transition-colors"
                        title="Відкрити угоду в Бітріксі"
                      >
                        угода #{o.bitrix_deal_id} ↗
                      </a>
                    ) : (
                      <span className="block text-amber-500 text-xs"
                        title="Замовлення живе лише в Мерчанті — у CRM його немає">
                        ⚠ немає угоди в Бітріксі
                      </span>
                    )}
                    {o.bitrix_error && (
                      <span className="block text-red-400 text-xs">⚠ {o.bitrix_error}</span>
                    )}
                    {sharesNumber(o) && (
                      <span className="block text-red-400 text-xs"
                        title="Цього дня під цим номером є ще одне замовлення">
                        ⚠ номер зайнято двічі
                      </span>
                    )}
                    {/* Перенесення: обидва боки кажуть, звідки й куди */}
                    {o.moved_to_order_id && (
                      <span className="block text-sky-400 text-xs"
                        title="Замовлення не втрачене: його перенесли на інший день">
                        перенесено на {shortDay(movedTo.get(o.moved_to_order_id)?.delivery_date)}
                        {movedTo.get(o.moved_to_order_id)?.manual_number != null
                          && ` → №${movedTo.get(o.moved_to_order_id)?.manual_number}`}
                      </span>
                    )}
                    {movedFrom.has(o.id) && (
                      <span className="block text-sky-400 text-xs"
                        title="Це те саме замовлення, перенесене з іншого дня">
                        перенесено з {shortDay(movedFrom.get(o.id)?.delivery_date)}
                      </span>
                    )}
                    {sharesPerson(o) && (
                      <span className="block text-amber-500 text-xs"
                        title="Той самий телефон на цю дату — схоже, замовлення завели двічі">
                        ⚠ той самий клієнт цього дня
                      </span>
                    )}
                    {!o.delivery_date && (isSetOrder(o) ? (
                      /* Сету день домовляє оператор у розмові — доти
                         порожня дата не хиба, а те, що треба зробити */
                      <span className="block text-amber-400 text-xs"
                        title="Сет: день доставки домовляє оператор із клієнтом">
                        день ще не домовлено
                      </span>
                    ) : o.shipping === 'np' ? (
                      /* Для Нової Пошти це не хиба, а стан: дати ще нема
                         з ким домовляти, і проставить її оператор */
                      <span className="block text-sky-400 text-xs"
                        title="Нова Пошта: дату доставки проставляє оператор, коли домовиться з клієнтом">
                        дату проставить оператор
                      </span>
                    ) : (
                      <span className="block text-amber-500 text-xs"
                        title="В угоді не заповнена дата доставки — замовлення не належить жодному дню">
                        ⚠ немає дати доставки
                      </span>
                    ))}
                    {Number(o.total ?? 0) === 0 && o.status !== 'Скасовано' && !isSetOrder(o) && (
                      <span className="block text-amber-500 text-xs"
                        title="В угоді немає жодної позиції — збирати нема чого">
                        ⚠ угода без товарів
                      </span>
                    )}
                    {/* Оцінка клієнта — поруч із номером, бо саме за номером
                        про замовлення й згадують */}
                    {o.review?.[0] && (
                      <span
                        className="block text-amber-400 text-xs"
                        title={o.review[0].comment ?? 'Без коментаря'}
                      >
                        {'\u2605'.repeat(o.review[0].rating)}
                        <span className="text-zinc-600">
                          {'\u2606'.repeat(5 - o.review[0].rating)}
                        </span>
                        {o.review[0].comment ? ' ✍' : ''}
                      </span>
                    )}
                  </td>
                  {/* Нотатка поруч із номером, як у маркетплейсах: пишуть її,
                      дивлячись на номер, і читати треба раніше за решту рядка */}
                  <td className="px-3 py-2 align-top min-w-[170px] max-w-[220px]">
                    <OperatorNote orderId={o.id} initial={o.operator_comment} readOnly={readOnly} />
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className="inline-block px-2 py-0.5 rounded text-xs font-medium
                                     bg-zinc-800 text-zinc-300">
                      {platformLabel(o.platform)}
                    </span>
                    {hasFastDelivery(o.items) && (
                      <span className="block mt-1 w-fit px-1.5 py-0.5 rounded text-[10px] font-semibold
                                       bg-amber-950 text-amber-300">⚡ Швидка доставка</span>
                    )}
                    {isPickup(o.address) && (
                      <span className="block mt-1 w-fit px-1.5 py-0.5 rounded text-[10px] font-semibold
                                       bg-emerald-950 text-emerald-300"
                        title={`Клієнт забирає сам — ${PICKUP_POINT}. Везти не треба`}>
                        🏪 Самовивіз
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-zinc-300 whitespace-nowrap text-xs">
                    {/* У непідтвердженого сету в полі стоїть «завтра» від
                        форми сайту — показувати його як день доставки
                        означає обіцяти день, про який ніхто не говорив */}
                    <span className={isSetOrder(o) && o.call_status !== 'confirmed'
                      ? 'text-zinc-600 line-through' : ''}>
                      {shortDate(o.delivery_date)}
                    </span>
                    {isSetOrder(o) && o.call_status !== 'confirmed' && o.delivery_date && (
                      <span className="block text-amber-500">день не узгоджено</span>
                    )}
                    {o.delivery_slot && <span className="block text-zinc-500">{o.delivery_slot}</span>}
                  </td>
                  <td className="px-3 py-2 text-zinc-300 text-xs whitespace-nowrap">
                    {o.warehouse || '—'}
                    {o.delivery_zone && (
                      <span className="block text-zinc-600">{o.delivery_zone}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-zinc-300">{o.customer_name || '—'}</td>
                  <td className="px-3 py-2 text-zinc-400 whitespace-nowrap">{o.customer_phone || '—'}</td>
                  <td className="px-3 py-2 text-zinc-400 text-xs max-w-[18rem]">
                    {o.address || '—'}
                    {/* Адреса самовивозу — це наша ж точка; пишемо прямо,
                        щоб ніхто не планував на неї кур'єра */}
                    {isPickup(o.address) && (
                      <span className="block mt-0.5 text-emerald-400">
                        🏪 самовивіз — {PICKUP_POINT}, клієнт забирає сам
                      </span>
                    )}
                    {/* Коментар покупця — поруч з адресою, бо найчастіше
                        він саме про неї: домофон, під'їзд, «подзвоніть
                        перед приїздом». Читати його треба до того, як
                        замовлення поїде, а не після дзвінка клієнта.
                        Червоний відрізняє його від наших помаранчевих
                        зауважень: ті до відома, це — зробити */}
                    {o.customer_comment && (
                      <span className="block mt-1 text-red-300 border-l-2 border-red-500 pl-2
                                       whitespace-pre-wrap break-words">
                        {o.customer_comment}
                      </span>
                    )}
                    {o.auto_problem && (
                      <span className="block text-amber-500 mt-0.5">
                        ⚠ бракує: {o.auto_problem}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right text-white tabular-nums whitespace-nowrap">
                    {isSetOrder(o) ? (
                      /* Кількість сетів правлять тут же: про неї домовляються
                         в розмові, і відкривати заради неї картку нема коли */
                      <SetPieces id={o.id} pieces={setPieces(o)} amount={setAmount(o)}
                        price={SET_PRICE[setProductOf(o.deal_title) ?? ''] ?? 0}
                        edited={o.set_pieces != null} readOnly={readOnly} />
                    ) : money(sumOf(o))}
                  </td>
                  <td className="px-3 py-2">
                    <StatusSelect
                      id={o.id}
                      platform={o.platform}
                      externalId={o.external_id}
                      status={o.status}
                      disabled={readOnly}
                    />
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <EditButton id={o.id} warehouses={warehouses} recheck={!!o.auto_problem}
                  twin={!!o.duplicate_of} me={me} />
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {o.share_token && (
                      <a
                        href={`/zamovlennya/${o.share_token}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-zinc-400 hover:text-white text-xs transition-colors"
                      >
                        Бланк ↗
                      </a>
                    )}
                    {/* Видалення поруч із бланком, але приглушене: це не
                        щоденна дія, і виглядати вона має відповідно */}
                    {!readOnly && (
                      <DeleteButton
                        id={o.id}
                        label={o.manual_number ? `№${o.manual_number}` : (o.external_id ?? 'замовлення')}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </WideScroll>
        </div>
      </div>
      {pageCount > 1 && <div className="flex items-center gap-4 text-sm text-zinc-400">
        <span>Сторінка {page} з {pageCount}</span>
        {page > 1 && <Link href={pageHref(page - 1)}>← Назад</Link>}
        {page < pageCount && <Link href={pageHref(page + 1)}>Далі →</Link>}
      </div>}
    </div>
  )
}
