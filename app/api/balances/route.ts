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

  const service = createServiceClient()
  const notedAt = new Date().toISOString()
  const notedBy = await currentUserId()

  const { error } = await service.from('marketplace_balances').upsert({
    platform,
    amount,
    noted_at: notedAt,
    noted_by: notedBy,
  }, { onConflict: 'platform' })

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 })

  /*
   * Поточна цифра живе в marketplace_balances, а журналу потрібна й
   * попередня: інакше не видно, коли рахунок поповнили й на скільки.
   * Якщо запис у журнал не вдасться — баланс усе одно збережено,
   * і казати про це помилкою було б неправдою.
   */
  await service.from('balance_notes').insert({
    platform, amount, noted_at: notedAt, noted_by: notedBy,
  })
  return NextResponse.json({ success: true })
}
