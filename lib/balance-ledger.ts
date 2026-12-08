/**
 * Резерв балансу під замовлення.
 *
 * Майданчик не списує комісію в мить замовлення — він її утримує. Далі
 * або замовлення доставлене, і утримане списується остаточно, або воно
 * скасоване чи повернене, і гроші вертаються на рахунок. Поки триває
 * доставка, сума на рахунку є, але вона вже чужа.
 *
 * Мерчант повторює це в себе рядком на кожне замовлення (`balance_ledger`),
 * щоб цифра «доступно» означала те саме, що й у кабінеті. Звіряє реєстр із
 * замовленнями одна функція в базі: вона ж і віддає підсумок, щоб не ходити
 * по ту саму цифру двічі.
 */
import type { createServiceClient } from '@/lib/supabase/service'

type Service = ReturnType<typeof createServiceClient>

export interface LedgerSummary {
  /** Утримано під замовлення, які ще в дорозі */
  reserved: number
  reservedOrders: number
  /** Списано остаточно — відколи цифру балансу востаннє підтверджували */
  charged: number
  chargedOrders: number
  /** Повернулось зі скасованих і повернених */
  released: number
  releasedOrders: number
  /** Від якого моменту рахуємо списане й повернене */
  since: string
}

interface Row {
  platform: string
  reserved: string | number
  reserved_orders: number
  charged_since: string | number
  charged_orders: number
  released_since: string | number
  released_orders: number
  since: string
}

const num = (v: string | number | null | undefined): number => {
  const n = typeof v === 'string' ? Number(v) : v ?? 0
  return Number.isFinite(n) ? Number(n) : 0
}

/**
 * Звести реєстр із замовленнями й віддати підсумок по кожному майданчику.
 *
 * Якщо база не відповіла — повертаємо порожню мапу, а не кидаємо далі:
 * баланс без резерву все одно корисніший за сторінку з помилкою.
 */
export async function syncBalanceLedger(service: Service): Promise<Map<string, LedgerSummary>> {
  const { data, error } = await service.rpc('sync_balance_ledger')
  if (error || !data) return new Map()

  return new Map((data as Row[]).map(r => [r.platform, {
    reserved: num(r.reserved),
    reservedOrders: r.reserved_orders ?? 0,
    charged: num(r.charged_since),
    chargedOrders: r.charged_orders ?? 0,
    released: num(r.released_since),
    releasedOrders: r.released_orders ?? 0,
    since: r.since,
  }]))
}
