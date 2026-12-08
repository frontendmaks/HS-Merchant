export const maxDuration = 300

import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { trackOpenWaybills } from '@/lib/np-tracking'
import { hasNpKey } from '@/lib/nova-poshta'
import { logCronRun } from '@/lib/cron-log'

/**
 * Питає Нову Пошту, де посилки.
 *
 * Нічого нікуди не надсилає й не міняє статусів: дописує поруч те, що
 * бачить пошта, і з цього база рахує стадію. Саме тому це безпечно робити
 * за розкладом — помилитись тут можна лише в бік «ми ще не знаємо».
 */
export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!hasNpKey()) {
    return NextResponse.json({ skipped: 'NOVA_POSHTA_API_KEY не налаштовано' })
  }

  const startedAt = Date.now()
  const limit = Math.min(Math.max(
    Number(new URL(request.url).searchParams.get('limit') ?? 100), 1), 300)

  const service = createServiceClient()
  const result = await trackOpenWaybills(service, limit)
  await logCronRun(service, 'track-ttn', startedAt, result, result.error)

  return NextResponse.json(result, { status: result.error ? 500 : 200 })
}
