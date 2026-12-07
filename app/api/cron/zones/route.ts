import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { refreshZones } from '@/lib/delivery-zones'
import { refreshShopHours } from '@/lib/shop-hours'
import { fetchCityData } from '@/lib/site-city-data'
import { logCronRun } from '@/lib/cron-log'

/* Три спроби з паузами — див. `fetchCityData`; хвилини на це вистачає */
export const maxDuration = 60

/**
 * Щоденне оновлення карти доставки.
 *
 * Зони на сайті змінюють рідко, але мовчки. Якщо наша копія відстане, склад у
 * замовленні буде не той, і дізнаємось ми про це від комірника.
 *
 * Карта й години складів лежать в одній відповіді сайту, тож питаємо її
 * один раз на прохід. Якщо сайт відповів сторінкою перевірки браузера —
 * `fetchCityData` стукає ще двічі, а як і це не допомогло, прохід
 * записує невдачу в журнал: саме її видно на сторінці «Стан системи»
 * червоним, із текстом помилки, а не тишею.
 */
export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const service = createServiceClient()
  const startedAt = Date.now()

  const city = await fetchCityData()
  if (!city.data) {
    const result = { updated: 0, tries: city.tries, hours: { shops: 0, slots: 0 } }
    await logCronRun(service, 'zones', startedAt, result, city.error)
    return NextResponse.json({ ...result, error: city.error }, { status: 500 })
  }

  const zones = await refreshZones(service, city.data)
  /* Години складів міняють там само, де й карту, — беремо їх тим самим проходом */
  const hours = await refreshShopHours(service, city.data)
  const result = { ...zones, tries: city.tries, hours }
  await logCronRun(service, 'zones', startedAt, result,
    zones.error ?? hours.error)
  return NextResponse.json(result)
}
