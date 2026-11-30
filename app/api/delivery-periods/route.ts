import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { currentActor } from '@/lib/order-events'
import { getCurrentRole } from '@/lib/getRole'
import { PAGE_ROLES } from '@/lib/roles'
import { normalizeSlot } from '@/lib/bitrix-slots'
import {
  loadPeriods, savePeriods, minutesOf, key,
  type DeliveryPeriods, type WarehousePeriods,
} from '@/lib/delivery-periods'

/**
 * Періоди міняє той, хто відповідає за роботу складу.
 *
 * Оператор ними користується, але не вирішує: зсунути прийом на годину
 * означає пообіцяти покупцеві доставку, яку хтось має встигнути.
 */
const CAN_EDIT: readonly string[] = PAGE_ROLES.deliveryPeriods

/** «14:00-18:00» або «14:00 — 18:00» — обидва приймаємо, зберігаємо одне */
const WINDOW = /^\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}$/

export async function POST(req: NextRequest) {
  const actor = await currentActor()
  const role = await getCurrentRole()
  if (!actor || !CAN_EDIT.includes(role ?? '')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json().catch(() => null) as {
    warehouse?: string
    acceptUntil?: string | null
    slots?: Record<string, string | null>
  } | null

  const name = (body?.warehouse ?? '').trim()
  if (!name) return NextResponse.json({ error: 'Не вказано склад' }, { status: 400 })

  const service = createServiceClient()
  const periods = await loadPeriods(service)
  const k = key(name)
  const own: WarehousePeriods = { ...(periods[k] ?? {}) }

  /*
   * Порожнє поле — не помилка, а «поверни як на сайті».
   *
   * Інакше зняти власну правку було б нічим: будь-яке значення тут
   * лишалось би сильнішим за першоджерело назавжди.
   */
  if (body && 'acceptUntil' in body) {
    const raw = (body.acceptUntil ?? '').trim()
    if (!raw) delete own.acceptUntil
    else if (minutesOf(raw) == null) {
      return NextResponse.json(
        { error: `Час прийому пишеться як 19:00, а не «${raw}»` }, { status: 400 })
    } else own.acceptUntil = raw
  }

  if (body?.slots) {
    const slots: Record<string, string> = { ...(own.slots ?? {}) }
    for (const [id, value] of Object.entries(body.slots)) {
      const raw = (value ?? '').trim()
      if (!raw) { delete slots[id]; continue }
      if (!WINDOW.test(raw)) {
        return NextResponse.json(
          { error: `Період пишеться як 14:00-18:00, а не «${raw}»` }, { status: 400 })
      }
      slots[id] = normalizeSlot(raw)
    }
    if (Object.keys(slots).length) own.slots = slots
    else delete own.slots
  }

  const next: DeliveryPeriods = { ...periods }
  if (Object.keys(own).length) next[k] = own
  else delete next[k]

  await savePeriods(service, next)
  return NextResponse.json({ ok: true, warehouse: k, periods: next[k] ?? null })
}
