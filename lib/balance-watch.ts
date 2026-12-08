/**
 * Попередження про баланс, який закінчується.
 *
 * Приходить у Мерчант — у дзвіночок, не в пошту й не в Телеграм: поповнює
 * рахунки одна людина, і те, що бачать усі, швидко перестають читати.
 *
 * Дивимось на доступне, а не на сам баланс: гроші, утримані під замовлення
 * в дорозі, на рахунку ще лежать, але витратити їх уже не можна, і
 * попереджати тоді, коли вільних не лишилось, — єдине, що має сенс.
 *
 * Про кожен поріг кажемо один раз. Поки баланс не підняли вище за всі
 * пороги, нового повідомлення не буде — навіть якщо він падає далі в межах
 * того самого порогу. Коли поповнили — відмітка стирається, і наступного
 * разу попередження прийде знову.
 */
import type { createServiceClient } from '@/lib/supabase/service'
import { marketplaceBalances, crossedThreshold, type MarketplaceBalance } from '@/lib/marketplace-balance'

type Service = ReturnType<typeof createServiceClient>

export interface WatchResult {
  platform: string
  amount: number | null
  threshold: number | null
  notified: number
  error?: string
}

/** Хто дізнається: власник рахунків, не вся команда */
async function recipients(service: Service): Promise<string[]> {
  const { data } = await service.from('profiles').select('id').eq('role', 'super_admin')
  return (data ?? []).map(r => r.id as string)
}

const money = (n: number) =>
  `${n.toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₴`

async function watchOne(service: Service, card: MarketplaceBalance, users: string[]): Promise<WatchResult> {
  if (card.error && card.available == null) {
    return { platform: card.platform, amount: null, threshold: null, notified: 0, error: card.error }
  }

  const threshold = crossedThreshold(card.available)
  const { data: seen } = await service
    .from('balance_alerts').select('threshold').eq('platform', card.platform).maybeSingle()
  const lastThreshold = (seen?.threshold as number | undefined) ?? null

  // Поповнили — забуваємо, що попереджали, щоб наступного разу сказати знову
  if (threshold === null) {
    if (lastThreshold !== null) {
      await service.from('balance_alerts').delete().eq('platform', card.platform)
    }
    return { platform: card.platform, amount: card.available, threshold: null, notified: 0 }
  }

  // Про цей поріг (або нижчий) уже казали
  if (lastThreshold !== null && threshold >= lastThreshold) {
    return { platform: card.platform, amount: card.available, threshold, notified: 0 }
  }

  const held = card.ledger && card.ledger.reserved > 0
    ? ` Утримано під ${card.ledger.reservedOrders} замовл.: ${money(card.ledger.reserved)}.`
    : ''
  const days = card.daysToLock != null ? ` До блокування ${card.daysToLock} дн.` : ''

  const rows = users.map(user_id => ({
    user_id,
    type: 'balance_low',
    title: `${card.label}: доступно ${money(card.available ?? 0)}`,
    body: `Менше ${threshold} ₴ — час поповнювати.${held}${days}`,
    link: '/balances',
  }))
  if (rows.length) await service.from('notifications').insert(rows)

  await service.from('balance_alerts').upsert({
    platform: card.platform,
    threshold,
    amount: card.available,
    notified_at: new Date().toISOString(),
  }, { onConflict: 'platform' })

  return { platform: card.platform, amount: card.available, threshold, notified: rows.length }
}

export async function watchBalances(service: Service): Promise<WatchResult[]> {
  const cards = await marketplaceBalances(service)
  const users = await recipients(service)

  const results: WatchResult[] = []
  for (const card of cards) results.push(await watchOne(service, card, users))
  return results
}
