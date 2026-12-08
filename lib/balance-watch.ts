/**
 * Попередження про баланс, який закінчується.
 *
 * Приходить у Мерчант — у дзвіночок, не в пошту й не в Телеграм: поповнює
 * рахунки одна людина, і те, що бачать усі, швидко перестають читати.
 *
 * Про кожен поріг кажемо один раз. Поки баланс не підняли вище за всі
 * пороги, нового повідомлення не буде — навіть якщо він падає далі в межах
 * того самого порогу. Коли поповнили — відмітка стирається, і наступного
 * разу попередження прийде знову.
 *
 * Стежимо лише за тим, що читаємо самі: Rozetka. Цифру Prom і MauDau вносить
 * руками та сама людина, якій би прийшло попередження, — сказати їй те, що
 * вона щойно написала, означало б навчити не читати дзвіночок.
 */
import type { createServiceClient } from '@/lib/supabase/service'
import { rozetkaBalance, crossedThreshold } from '@/lib/marketplace-balance'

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

export async function watchBalances(service: Service): Promise<WatchResult[]> {
  const card = await rozetkaBalance()
  if (card.error) {
    return [{ platform: card.platform, amount: null, threshold: null, notified: 0, error: card.error }]
  }

  const threshold = crossedThreshold(card.amount)
  const { data: seen } = await service
    .from('balance_alerts').select('threshold').eq('platform', card.platform).maybeSingle()
  const lastThreshold = (seen?.threshold as number | undefined) ?? null

  // Поповнили — забуваємо, що попереджали, щоб наступного разу сказати знову
  if (threshold === null) {
    if (lastThreshold !== null) {
      await service.from('balance_alerts').delete().eq('platform', card.platform)
    }
    return [{ platform: card.platform, amount: card.amount, threshold: null, notified: 0 }]
  }

  // Про цей поріг (або нижчий) уже казали
  if (lastThreshold !== null && threshold >= lastThreshold) {
    return [{ platform: card.platform, amount: card.amount, threshold, notified: 0 }]
  }

  const users = await recipients(service)
  const days = card.daysToLock != null ? ` До блокування ${card.daysToLock} дн.` : ''
  const rows = users.map(user_id => ({
    user_id,
    type: 'balance_low',
    title: `${card.label}: баланс ${money(card.amount ?? 0)}`,
    body: `Менше ${threshold} ₴ — час поповнювати.${days}`,
    link: '/balances',
  }))
  if (rows.length) await service.from('notifications').insert(rows)

  await service.from('balance_alerts').upsert({
    platform: card.platform,
    threshold,
    amount: card.amount,
    notified_at: new Date().toISOString(),
  }, { onConflict: 'platform' })

  return [{ platform: card.platform, amount: card.amount, threshold, notified: rows.length }]
}
