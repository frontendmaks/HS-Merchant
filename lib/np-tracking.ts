/**
 * Відстеження накладних — щоб стадія замовлення не відставала від посилки.
 *
 * Статус на майданчику ставить майданчик, і це його право: наші зміни там
 * однаково нічого б не значили після передачі кур'єру. Але питання «де
 * замовлення насправді» відповіді від майданчика не має — Prom лишає
 * «Прийнято» назавжди. Тому ми не чіпаємо статус, а дописуємо поруч те, що
 * каже Нова Пошта, і стадію рахує база з обох.
 *
 * Черга — за часом останньої перевірки: спершу ті, кого не питали ніколи.
 * Накладні в кінцевому стані (отримано, повернення, видалено) з черги
 * виходять: їм більше нема куди рухатись.
 */
import type { createServiceClient } from '@/lib/supabase/service'
import { trackWaybills } from '@/lib/nova-poshta'
import { NP_FINAL_CODES, NP_DELIVERED_CODES } from '@/lib/order-stage'
import { hasWaybill } from '@/lib/order-statuses'
import { kyivToIso } from '@/lib/chat-marketplaces'

type Service = ReturnType<typeof createServiceClient>

export interface TrackResult {
  checked: number
  updated: number
  delivered: number
  skipped: number
  error?: string
}

export async function trackOpenWaybills(
  service: Service,
  limit = 100,
): Promise<TrackResult> {
  const result: TrackResult = { checked: 0, updated: 0, delivered: 0, skipped: 0 }

  const { data, error } = await service
    .from('orders')
    .select('id, ttn, customer_phone, np_status_code')
    .not('ttn', 'is', null)
    /* Замовлення, яке вже дійшло, скасоване або повернулось, питати нема про
       що: пошта скаже те саме, а черга стане з сотень закритих накладних, і
       ті кільканадцять відкритих до неї не доходять. */
    .not('stage', 'in', '(delivered,canceled,returned)')
    .or(`np_status_code.is.null,np_status_code.not.in.(${NP_FINAL_CODES.join(',')})`)
    .order('np_tracked_at', { ascending: true, nullsFirst: true })
    .limit(limit)

  if (error) return { ...result, error: error.message }

  const rows = data ?? []
  const now = new Date().toISOString()

  /* У полі ТТН буває не ТТН: в одному замовленні там лежить «нема товару»,
     в іншому — телефон. Питати про них пошту нема про що, але відмітку про
     перевірку вони отримують, інакше назавжди лишаються на початку черги. */
  const trackable = rows.filter(o => hasWaybill(o.ttn as string))
  const junk = rows.filter(o => !hasWaybill(o.ttn as string))
  result.skipped = junk.length

  for (const o of junk) {
    await service.from('orders').update({ np_tracked_at: now }).eq('id', o.id)
  }
  if (trackable.length === 0) return result

  const tracked = await trackWaybills(trackable.map(o => ({
    number: (o.ttn as string).replace(/\s/g, ''),
    phone: o.customer_phone as string | null,
  })))
  const byNumber = new Map(tracked.map(t => [t.number, t]))
  result.checked = trackable.length

  for (const o of trackable) {
    const t = byNumber.get((o.ttn as string).replace(/\s/g, ''))
    const patch: Record<string, unknown> = { np_tracked_at: now }

    /* Код 3 — «номер не знайдено»: накладна не наша або ще не створена.
       Записувати його як стан посилки означало б видати незнання за факт. */
    if (t && t.code !== 3) {
      patch.np_status_code = t.code
      patch.np_status = t.status
      if (NP_DELIVERED_CODES.includes(t.code) && t.deliveredAt) {
        patch.np_delivered_at = npDate(t.deliveredAt)
      }
      if (t.code !== o.np_status_code) {
        result.updated++
        if (NP_DELIVERED_CODES.includes(t.code)) result.delivered++
      }
    }
    await service.from('orders').update(patch).eq('id', o.id)
  }

  return result
}

/** Пошта віддає «2026-11-29 15:28:54» за київським часом */
function npDate(raw: string): string | null {
  try {
    const iso = kyivToIso(raw)
    return Number.isNaN(new Date(iso).getTime()) ? null : iso
  } catch { return null }
}
