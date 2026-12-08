/**
 * Баланси майданчиків — скільки грошей лишилось на рахунку кожного.
 *
 * Питання одне: коли поповнювати. Відповідь на нього вміє дати тільки
 * Rozetka: її єдиний баланс списується щодня (роялті, реклама, логістика),
 * і коли він піде в мінус, магазин блокують — сама Rozetka рахує, скільки
 * днів лишилось. Prom і MauDau балансу через API не віддають узагалі:
 * у Prom API це товари, замовлення й клієнти, у MauDau —
 * `/v1/merchant/...` без жодного фінансового маршруту. Тому їхні картки
 * чесно кажуть, що цифри немає, і ведуть у кабінет, замість показувати
 * вигадане число.
 */

import { rozetkaGet } from '@/lib/rozetka-api'

export interface BalancePart {
  label: string
  amount: number
}

export interface MarketplaceBalance {
  platform: 'rozetka' | 'prom' | 'maudau'
  label: string
  /** Головна цифра в гривнях; null — майданчик її не віддає */
  amount: number | null
  /** З чого вона складається — лише ненульове */
  parts: BalancePart[]
  /** Скільки днів до блокування, якщо майданчик це рахує */
  daysToLock: number | null
  /** Чому цифри немає */
  note: string | null
  /** Помилка запиту — на відміну від note, це поламалось, а не відсутнє */
  error: string | null
  cabinetUrl: string
}

/** Нижче цієї суми картка світиться — пора поповнювати */
export const LOW_BALANCE_UAH = 500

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

export async function rozetkaBalance(): Promise<MarketplaceBalance> {
  const card: MarketplaceBalance = {
    platform: 'rozetka',
    label: 'Rozetka',
    amount: null,
    parts: [],
    daysToLock: null,
    note: null,
    error: null,
    cabinetUrl: 'https://seller.rozetka.com.ua/',
  }

  try {
    const content = await rozetkaGet<ConsolidatedBalance>('/balance-consolidated/balance')
    const b = content?.balance
    if (!b) throw new Error('Rozetka не віддала балансу')

    card.amount = num(b.balance_total || b.consolidated)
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

/** Картки майданчиків, які балансу не віддають, — без запиту, бо запитувати нічого */
const WITHOUT_API: MarketplaceBalance[] = [
  {
    platform: 'prom',
    label: 'Prom.ua',
    amount: null,
    parts: [],
    daysToLock: null,
    note: 'Prom не віддає баланс через API — у ньому лише товари, замовлення й клієнти. '
      + 'Дивитись і поповнювати доводиться в кабінеті.',
    error: null,
    cabinetUrl: 'https://my.prom.ua/',
  },
  {
    platform: 'maudau',
    label: 'MauDau',
    amount: null,
    parts: [],
    daysToLock: null,
    note: 'MauDau не віддає баланс через API — у кабінетному API немає жодного фінансового '
      + 'маршруту. Дивитись доводиться в кабінеті.',
    error: null,
    cabinetUrl: 'https://merchant.maudau.com.ua/',
  },
]

/** Усі майданчики разом — Rozetka запитом, решта поясненням */
export async function marketplaceBalances(): Promise<MarketplaceBalance[]> {
  return [await rozetkaBalance(), ...WITHOUT_API]
}
