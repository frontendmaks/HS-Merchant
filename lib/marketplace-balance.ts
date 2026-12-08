/**
 * Баланси майданчиків — скільки грошей лишилось на рахунку кожного.
 *
 * Питання одне: коли поповнювати. Відповідь на нього сам віддає тільки
 * Rozetka: її єдиний баланс списується щодня (роялті, реклама, логістика),
 * а коли піде в мінус — магазин блокують, і скільки днів лишилось, Rozetka
 * рахує сама.
 *
 * Prom і MauDau балансу не віддають, і це перевірено запитами, а не
 * здогадом: у Prom API живі лише товари, замовлення, клієнти й
 * повідомлення — будь-яка адреса з грошима відповідає 404 там, де
 * /clients/list відповідає 200. MauDau на кожен фінансовий маршрут каже
 * «Route ... does not exist», поки /orders працює. Тому їхню цифру
 * переписують із кабінету руками, і картка підписує її датою: стара цифра,
 * яку видають за свіжу, гірша за її відсутність.
 */

import { rozetkaGet } from '@/lib/rozetka-api'
import type { createServiceClient } from '@/lib/supabase/service'

type Service = ReturnType<typeof createServiceClient>

export type BalancePlatform = 'rozetka' | 'prom' | 'maudau'

export interface BalancePart {
  label: string
  amount: number
}

export interface MarketplaceBalance {
  platform: BalancePlatform
  label: string
  /** Головна цифра в гривнях; null — цифри немає */
  amount: number | null
  /** Звідки цифра: сам майданчик чи людина з кабінету */
  source: 'api' | 'manual' | 'none'
  /** Коли цифру внесли — лише для manual */
  notedAt: string | null
  /** З чого вона складається — лише ненульове */
  parts: BalancePart[]
  /** Скільки днів до блокування, якщо майданчик це рахує */
  daysToLock: number | null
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
  source: 'none',
  notedAt: null,
  parts: [],
  daysToLock: null,
  note: null,
  error: null,
  cabinetUrl: CABINETS[platform],
})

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
  }
  return card
}

/** Майданчики, цифру яких доводиться переписувати з кабінету */
const MANUAL_PLATFORMS: BalancePlatform[] = ['prom', 'maudau']

const MANUAL_NOTE: Record<string, string> = {
  prom: 'Prom балансу через API не віддає — у ньому лише товари, замовлення, '
    + 'клієнти й повідомлення. Цифру переписують із кабінету.',
  maudau: 'MauDau балансу через API не віддає — у кабінетному API немає '
    + 'жодного фінансового маршруту. Цифру переписують із кабінету.',
}

/** Усі майданчики разом: Rozetka запитом, решта — тим, що внесли руками */
export async function marketplaceBalances(service: Service): Promise<MarketplaceBalance[]> {
  const [rozetka, { data: noted }] = await Promise.all([
    rozetkaBalance(),
    service.from('marketplace_balances').select('platform, amount, noted_at'),
  ])

  const byPlatform = new Map((noted ?? []).map(r => [r.platform as string, r]))

  const manual = MANUAL_PLATFORMS.map(p => {
    const card = blank(p)
    card.note = MANUAL_NOTE[p]
    const row = byPlatform.get(p)
    if (row) {
      card.amount = num(row.amount)
      card.source = 'manual'
      card.notedAt = row.noted_at as string
    }
    return card
  })

  return [rozetka, ...manual]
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
