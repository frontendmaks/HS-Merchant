import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { watchBalances } from '@/lib/balance-watch'
import { logCronRun } from '@/lib/cron-log'

/** Дивиться на баланс майданчиків і попереджає, коли час поповнювати. */
export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const startedAt = Date.now()
  const service = createServiceClient()
  const result = await watchBalances(service)
  await logCronRun(service, 'balance-watch', startedAt, { result }, result[0]?.error)
  return NextResponse.json({ result })
}
