export const maxDuration = 300

import { NextRequest, NextResponse } from 'next/server'
import { drainBitrixEvents } from '@/lib/bitrix-event-queue'
import { drainOrderEffects } from '@/lib/order-effects'
import { deliverWebhooks } from '@/lib/integration-webhooks'
import { createServiceClient } from '@/lib/supabase/service'
import { sweepPreorderDeals } from '@/lib/set-fresh-deal'
import { logCronRun } from '@/lib/cron-log'

/**
 * Друга спроба для вебхуків, які не пройшли з першого разу.
 *
 * Основна відправка йде одразу після зміни. Сюди потрапляє те, що не
 * доставилось: Бітрікс лежав, мережа впала, таймаут. Раз на п'ять хвилин
 * черга перебирається заново з наростаючими паузами.
 */
export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const startedAt = Date.now()
  try {
    await Promise.all([drainOrderEffects(5), drainBitrixEvents(3)])
    const result = await deliverWebhooks()

    /*
     * Заразом підбираємо передзамовлення, які вже комплектуються, а
     * 1С їх не бачить: стадію міг посунути менеджер у Бітріксі, і тоді
     * зміна статусу, яка заводить свіжу угоду, не спрацювала зовсім.
     */
    const preorders = await sweepPreorderDeals(createServiceClient(), 5)
      .catch(e => ({ checked: 0, needs: 0, moved: 0, errors: [String(e)] }))

    await logCronRun(createServiceClient(), 'webhooks', startedAt, { ...result, preorders })

    // Раз на годину прибираємо історію: журнал звернень при 120 запитах за
    // хвилину — це 170 тисяч рядків на добу, і без чистки вони лишались би
    // назавжди
    if (new Date().getMinutes() < 5) {
      await createServiceClient().rpc('prune_integration_history')
    }

    return NextResponse.json({ ok: true, ...result, preorders })
  } catch (e) {
    await logCronRun(createServiceClient(), 'webhooks', startedAt, null, String(e))
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 })
  }
}
