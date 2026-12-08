import { NextResponse, type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCurrentRole, canAccess } from '@/lib/getRole'
import { currentUserId } from '@/lib/session'

/**
 * Майданчики, баланс яких можна внести руками.
 *
 * Усі три: Prom і MauDau свого балансу не віддають зовсім, а в Rozetka
 * ручна цифра лежить запасним аеродромом — якщо її API не відповість,
 * сторінка покаже останнє, що бачила людина, з датою.
 */
const MANUAL = ['rozetka', 'prom', 'maudau']

/** POST /api/balances — записати цифру, переписану з кабінету */
export async function POST(request: NextRequest) {
  const role = await getCurrentRole()
  if (!canAccess('balances', role)) {
    return NextResponse.json({ success: false, error: 'Немає доступу' }, { status: 403 })
  }

  const { platform, amount } = await request.json() as { platform?: string; amount?: number }
  if (!platform || !MANUAL.includes(platform)) {
    return NextResponse.json({ success: false, error: 'Невідомий майданчик' }, { status: 400 })
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return NextResponse.json({ success: false, error: 'Потрібне число' }, { status: 400 })
  }

  const { error } = await createServiceClient().from('marketplace_balances').upsert({
    platform,
    amount,
    noted_at: new Date().toISOString(),
    noted_by: await currentUserId(),
  }, { onConflict: 'platform' })

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 })
  return NextResponse.json({ success: true })
}
