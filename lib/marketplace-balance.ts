/**
 * Баланси майданчиків — скільки грошей лишилось на рахунку кожного.
 *
 * Питання одне: коли поповнювати. Відповідь на нього сам віддає тільки
 * Rozetka: її єдиний баланс списується щодня (роялті, реклама, логістика),
 * а коли піде в мінус — магазин блокують, і скільки днів лишилось, Rozetka
 * рахує сама.
 *
 * Prom і MauDau перевірені по їхніх власних специфікаціях, не навмання:
 *
 *  • Prom — офіційний OpenAPI (prom.ua/cloud-cgi/static/uaprom-static/docs/
 *    swagger/documentation.json) має рівно 21 маршрут: товари, замовлення,
 *    групи, клієнти, повідомлення, доставка, способи оплати. Фінансів
 *    немає жодних — балансу в тому API просто не існує.
 *
 *  • MauDau — маршрут балансу існує: кабінет читає
 *    /v1/merchant/wallet/statistics на тому самому хості. Нашому токену
 *    публічного API він відповідає «wrong scope», а не «route does not
 *    exist», тобто бракує лише доступу. Кабінет входить через
 *    /v1/merchant_employees/login, і це вже інший обліковий запис.
 *
 * Тому їхню цифру поки переписують із кабінету руками, і картка підписує
 * її датою: стара цифра, яку видають за свіжу, гірша за її відсутність.
 */

import { rozetkaGet } from '@/lib/rozetka-api'
import { syncBalanceLedger, type LedgerSummary } from '@/lib/balance-ledger'
import type { createServiceClient } from '@/lib/supabase/service'

type Service = ReturnType<typeof createServiceClient>

export type BalancePlatform = 'rozetka' | 'prom' | 'maudau'

export interface BalancePart {
  label: string
  amount: number
}

/**
 * Скільки ще протримається баланс.
 *
 * Сама сума нічого не каже: 661 ₴ — це багато чи мало, залежить від того,
 * як швидко їх списують. Rozetka веде історію операцій по єдиному балансу,
 * і з неї видно темп: роялті списується після продажів, тож темп нерівний,
 * і прогноз тут — оцінка, а не дата в календарі.
 */
export interface BalanceBurn {
  /** За скільки днів рахували темп */
  days: number
  /** Скільки списано за цей час */
  spent: number
  perDay: number
  /** На скільки днів вистачить за цим темпом */
  daysLeft: number | null
  /** Дата, до якої вистачить, — рахуємо тут, щоб сторінка лишалась чистою */
  until: string | null
  /** Остання операція — дата й сума */
  last: { date: string; title: string; amount: number } | null
}

export interface MarketplaceBalance {
  platform: BalancePlatform
  label: string
  /** Головна цифра в гривнях; null — цифри немає */
  amount: number | null
  /** Скільки з неї вільні: баланс мінус утримане під замовлення в дорозі */
  available: number | null
  /** Цифра, яку внесли руками, до відрахування списаного відтоді */
  base: number | null
  /** Резерв під замовлення: утримане, списане, повернене */
  ledger: LedgerSummary | null
  /** Звідки цифра: сам майданчик чи людина з кабінету */
  source: 'api' | 'manual' | 'none'
  /** Коли цифру внесли — лише для manual */
  notedAt: string | null
  /** З чого вона складається — лише ненульове */
  parts: BalancePart[]
  /** Скільки днів до блокування, якщо майданчик це рахує */
  daysToLock: number | null
  /** Темп витрат — лише там, де майданчик віддає історію операцій */
  burn: BalanceBurn | null
  /** Чому цифри немає або звідки вона взялась */
  note: string | null
  /** Помилка запиту — на відміну від note, це поламалось, а не відсутнє */
  error: string | null
  cabinetUrl: string
}

/**
 * Пороги попередження.
 *
 * Перший — щоб устигнути поповнити спокійно, другий — щоб не проґавити.
 * Про кожен кажемо один раз: друге повідомлення про те саме перестають
 * читати обидва.
 */
export const BALANCE_THRESHOLDS = [1000, 500] as const
export const LOW_BALANCE_UAH = BALANCE_THRESHOLDS[0]

interface ConsolidatedBalance {
  balance: {
    total: number
    consolidated: number
    royalty: number
    advertising: number
    advertising_fixed: number
    logistic: number
    rich_content: number
    promotional: number
    premium: number
    balance_total: number
    bonus: number
  }
  count_days_to_lock: number | null
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : 0
  return Number.isFinite(n) ? n : 0
}

const CABINETS: Record<BalancePlatform, string> = {
  rozetka: 'https://seller.rozetka.com.ua/',
  prom: 'https://my.prom.ua/',
  maudau: 'https://merchant.maudau.com.ua/',
}

const LABELS: Record<BalancePlatform, string> = {
  rozetka: 'Rozetka',
  prom: 'Prom.ua',
  maudau: 'MauDau',
}

const blank = (platform: BalancePlatform): MarketplaceBalance => ({
  platform,
  label: LABELS[platform],
  amount: null,
  available: null,
  base: null,
  ledger: null,
  source: 'none',
  notedAt: null,
  parts: [],
  daysToLock: null,
  burn: null,
  note: null,
  error: null,
  cabinetUrl: CABINETS[platform],
})

interface ConsolidatedOperation {
  operation_type_title: string
  /** Списання — від'ємне число */
  debit: number | string
  credit: number | string
  transaction_ts: string
}

/** За скільки днів назад міряємо темп витрат */
const BURN_WINDOW_DAYS = 180

/**
 * Темп витрат з історії операцій єдиного балансу.
 *
 * Вікно широке навмисне: роялті списують не щодня, а після продажів, і за
 * останній місяць списань може не бути жодного. Короткого вікна вистачило
 * б, щоб показати «вистачить на три роки» рівно перед тим, як прийде
 * рахунок за квартал.
 */
async function consolidatedBurn(amount: number | null): Promise<BalanceBurn | null> {
  const content = await rozetkaGet<{ consolidatedBalances?: ConsolidatedOperation[] }>(
    '/balance-consolidated/search?page=1&per_page=100')
  const ops = content?.consolidatedBalances ?? []
  if (ops.length === 0) return null

  const since = Date.now() - BURN_WINDOW_DAYS * 86_400_000
  const inWindow = ops.filter(o => Date.parse(o.transaction_ts.replace(' ', 'T')) >= since)

  // Списання приходять від'ємним debit; беремо модуль, щоб «витрачено» читалось
  const spent = inWindow.reduce((sum, o) => sum + Math.max(0, -num(o.debit)), 0)
  const perDay = spent / BURN_WINDOW_DAYS
  const first = ops[0]

  const daysLeft = perDay > 0 && amount != null && amount > 0
    ? Math.round(amount / perDay)
    : null

  return {
    days: BURN_WINDOW_DAYS,
    spent,
    perDay,
    daysLeft,
    until: daysLeft != null
      ? new Date(Date.now() + daysLeft * 86_400_000).toISOString()
      : null,
    last: first ? {
      date: first.transaction_ts,
      title: first.operation_type_title,
      amount: num(first.debit) || num(first.credit),
    } : null,
  }
}

export async function rozetkaBalance(): Promise<MarketplaceBalance> {
  const card = blank('rozetka')

  try {
    const content = await rozetkaGet<ConsolidatedBalance>('/balance-consolidated/balance')
    const b = content?.balance
    if (!b) throw new Error('Rozetka не віддала балансу')

    card.amount = num(b.balance_total || b.consolidated)
    card.source = 'api'
    card.daysToLock = content.count_days_to_lock ?? null
    card.parts = [
      { label: 'Єдиний баланс', amount: num(b.consolidated) },
      { label: 'Реклама', amount: num(b.advertising) + num(b.advertising_fixed) },
      { label: 'Логістика', amount: num(b.logistic) },
      { label: 'Просування', amount: num(b.promotional) },
      { label: 'Преміум', amount: num(b.premium) },
      { label: 'Rich-контент', amount: num(b.rich_content) },
      { label: 'Роялті', amount: num(b.royalty) },
      { label: 'Бонуси', amount: num(b.bonus) },
    ].filter(p => p.amount !== 0)
  } catch (e) {
    card.error = e instanceof Error ? e.message : String(e)
    return card
  }

  /*
   * Аванс і темп витрат — приємне доповнення, а не сама відповідь. Якщо
   * котрийсь із цих запитів не вдасться, картка має показати баланс, а не
   * помилку замість нього.
   */
  const [prepayment, burn] = await Promise.allSettled([
    rozetkaGet<number>('/balances/prepayment'),
    consolidatedBurn(card.amount),
  ])
  if (prepayment.status === 'fulfilled' && num(prepayment.value) !== 0) {
    card.parts.push({ label: 'Аванс', amount: num(prepayment.value) })
  }
  if (burn.status === 'fulfilled') card.burn = burn.value

  return card
}

/** Майданчики, які свого балансу через API не віддають */
const MANUAL_PLATFORMS: BalancePlatform[] = ['prom', 'maudau']

const MANUAL_NOTE: Record<string, string> = {
  prom: 'За офіційним OpenAPI Prom фінансових маршрутів не має зовсім: у ньому '
    + '21 метод — товари, замовлення, групи, клієнти, повідомлення, доставка й '
    + 'способи оплати. Цифру переписують із кабінету.',
  maudau: 'Маршрут балансу в MauDau є — кабінет читає /merchant/wallet/statistics, '
    + 'але нашому токену він відповідає «wrong scope». Потрібен доступ до гаманця '
    + 'для API-користувача; доки його немає, цифру переписують із кабінету.',
}

/**
 * Накласти резерв на картку.
 *
 * Для цифри з кабінету відлік іде від моменту, коли її внесли: усе, що
 * майданчик списав після того, з неї віднімається, бо вона цього ще не
 * бачила. Для живої цифри Rozetka — навпаки: списане в ній уже враховано,
 * і віднімати його вдруге означало б рахувати ті самі гроші двічі.
 *
 * Утримане віднімається завжди: його жоден баланс ще не торкнувся.
 */
function applyLedger(card: MarketplaceBalance, ledger: LedgerSummary | undefined): MarketplaceBalance {
  card.ledger = ledger ?? null
  if (card.amount == null) return card

  if (card.source === 'manual' && ledger) {
    card.base = card.amount
    card.amount = card.amount - ledger.charged
  }
  card.available = card.amount - (ledger?.reserved ?? 0)
  return card
}

/**
 * Усі майданчики разом.
 *
 * Rozetka відповідає сама; решта — цифрою з кабінету. Якщо Rozetka не
 * відповіла, а цифру по ній вносили руками, картка показує її: стара
 * цифра з підписом краща за порожнє місце, коли баланс ось-ось скінчиться.
 */
export async function marketplaceBalances(service: Service): Promise<MarketplaceBalance[]> {
  const [rozetka, { data: noted }, ledger] = await Promise.all([
    rozetkaBalance(),
    service.from('marketplace_balances').select('platform, amount, noted_at'),
    syncBalanceLedger(service),
  ])

  const byPlatform = new Map((noted ?? []).map(r => [r.platform as string, r]))

  const fromCabinet = (card: MarketplaceBalance) => {
    const row = byPlatform.get(card.platform)
    if (!row) return card
    card.amount = num(row.amount)
    card.source = 'manual'
    card.notedAt = row.noted_at as string
    return card
  }

  // Rozetka: ручна цифра — запасний аеродром, а не заміна живої
  if (rozetka.amount == null) fromCabinet(rozetka)

  const manual = MANUAL_PLATFORMS.map(p => {
    const card = blank(p)
    card.note = MANUAL_NOTE[p]
    return fromCabinet(card)
  })

  return [rozetka, ...manual].map(c => applyLedger(c, ledger.get(c.platform)))
}

/**
 * Який поріг пробито.
 *
 * Найнижчий із пробитих: коли на рахунку 300, казати «менше 1000» —
 * применшувати.
 */
export function crossedThreshold(amount: number | null): number | null {
  if (amount == null) return null
  const crossed = BALANCE_THRESHOLDS.filter(t => amount < t)
  return crossed.length ? Math.min(...crossed) : null
}
