import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { currentActor } from '@/lib/order-events'
import { resolveAddress, GeocoderUnavailable } from '@/lib/delivery-zones'
import { slotsForDate, firstAvailable, windowsFrom } from '@/lib/delivery-slots'
import { getSetting } from '@/lib/settings'
import { loadShopHours } from '@/lib/shop-hours'
import { loadPeriods, labelsFor, acceptUntilFor } from '@/lib/delivery-periods'

/**
 * POST /api/orders/manual/resolve
 *
 * Адреса → склад, і доступні періоди на дату. Одним запитом, бо оператор
 * питає обидва одночасно: вписав адресу — хоче бачити, звідки поїде й коли
 * можна привезти.
 */
export async function POST(req: NextRequest) {
  if (!await currentActor()) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { address, date, warehouse } = await req.json().catch(() => ({})) as
    { address?: string; date?: string; warehouse?: string }

  const service = createServiceClient()

  /**
   * Мовчання геокодера — не вирок адресі.
   *
   * Оператор на лінії з клієнтом: сказати йому «адресу не розпізнано», коли
   * насправді не відповів чужий сервіс, означає змусити правити те, що й так
   * правильне. Кажемо як є — і склад він обере сам.
   */
  let resolved: Awaited<ReturnType<typeof resolveAddress>> =
    { point: null, zone: null, warehouse: null, note: null }

  if (address?.trim()) {
    try {
      // Дата вже в запиті — від неї залежить, якою картою ділять місто:
      // недільна інша, і склад за тією самою адресою буде інший
      resolved = await resolveAddress(service, address, date)
    } catch (e) {
      resolved = {
        point: null, zone: null, warehouse: null,
        note: e instanceof GeocoderUnavailable
          ? 'Довідник адрес не відповідає — оберіть склад вручну'
          : 'Адресу не вдалося перевірити — оберіть склад вручну',
      }
    }
  }

  const buffer = await getSetting(service, 'delivery_buffer_minutes')

  /*
   * Періоди — того складу, звідки поїде.
   *
   * Склад беремо спершу з адреси, а як вона мовчить — той, що оператор
   * обрав руками. Інакше Гуртівні показувались чужі вікна, і її вечір
   * закривався на годину раніше, ніж вона возить.
   */
  const [hours, periods] = await Promise.all([loadShopHours(service), loadPeriods(service)])
  const forWarehouse = resolved.warehouse ?? warehouse ?? null
  const windows = windowsFrom(labelsFor(hours, periods, forWarehouse))
  /* Час прийому зі сторінки «Періоди» — він теж належить складу */
  const accept = forWarehouse ? acceptUntilFor(periods, forWarehouse) : null

  /*
   * Найраніше, коли цей склад ще повезе.
   *
   * Форма підставляє дату до того, як відомий склад, — і о 16:45
   * пропонувала Гуртівні завтра, хоч її вечірнє вікно відкрите до
   * 17:40. Віддаємо найраніше разом із періодами: якщо оператор дати
   * ще не чіпав, форма посунеться на неї сама.
   */
  const earliest = firstAvailable(buffer, new Date(), windows, accept)
  const when = date || earliest.date

  return NextResponse.json({
    zone: resolved.zone,
    warehouse: resolved.warehouse,
    note: resolved.note,
    coordinates: resolved.point ? { lat: resolved.point.lat, lng: resolved.point.lng } : null,
    matched_address: resolved.point?.display_name ?? null,
    date: when,
    earliest,
    slots: slotsForDate(when, buffer, new Date(), windows, accept),
  })
}
