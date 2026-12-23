/**
 * POST /api/orders/<id>/not-duplicate — «це не дубль».
 *
 * Огляд зупиняє молодший із двох схожих замовлень: той самий телефон,
 * день, період і сума до копійки за півгодини — зазвичай це форма сайту,
 * надіслана двічі. Але буває й життя: одна клієнтка замовила два
 * однакові сети на дві адреси, і обидва треба везти.
 *
 * Поки замовлення стоїть із позначкою дубля, воно не бере номера,
 * не їде на дошку й не потрапляє в комплектацію. Тому рішення людини
 * знімає позначку й повертає замовлення в чергу огляду — а щоб
 * наступний прохід не впізнав близнюка знову, рішення лишається
 * записаним у самому замовленні.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { currentActor, logOrderEvent } from '@/lib/order-events'
import { broadcastOrderChange } from '@/lib/order-broadcast'
import { getCurrentRole } from '@/lib/getRole'

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const actor = await currentActor()
  if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (await getCurrentRole() === 'viewer') {
    return NextResponse.json({ error: 'Лише перегляд' }, { status: 403 })
  }

  const { id } = await params
  const service = createServiceClient()

  const { data: order } = await service.from('orders')
    .select('id, duplicate_of, auto_problem').eq('id', id).maybeSingle()

  if (!order) return NextResponse.json({ error: 'Замовлення не знайдено' }, { status: 404 })

  const { error } = await service.from('orders').update({
    twin_ok: true,
    duplicate_of: null,
    /* Хибу знімаємо лише ту, що про дубль: решта зауважень не наша справа */
    ...((order.auto_problem as string | null)?.includes('дубл')
      ? { auto_problem: null } : {}),
    /* Нехай огляд пройде заново: звідти номер, склад і картка на дошці */
    auto_done_at: null,
    updated_at: new Date().toISOString(),
  }).eq('id', id)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  await logOrderEvent(service, id, 'not_duplicate',
    { old: (order.duplicate_of as string | null) ?? null, new: null }, actor)
  await broadcastOrderChange(id, 'status')

  return NextResponse.json({ ok: true })
}
