/**
 * Скільки сетів у заявці — уточнення після розмови з клієнтом.
 *
 * На сайті клієнт замовляє один сет, а в розмові домовляється інакше
 * («вирішили брати три»). Позицій у такій угоді немає зовсім, тож
 * кількість нема де правити: єдиний слід — сума угоди, а її Бітрікс у
 * цій воронці через API не міняє (відповідає «готово» й лишає старе
 * число, бо рахує суму з товарів).
 *
 * Тому домовлене тримаємо в себе, а в угоду ставимо сам сет рядком
 * товару: тоді й сума рахується правильно, і 1С бачить номенклатуру.
 * Якщо рядок не став, кажемо про це вголос — менеджер у CRM має знати,
 * що число застаріло.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { currentActor, logOrderEvent } from '@/lib/order-events'
import { broadcastOrderChange } from '@/lib/order-broadcast'
import { getCurrentRole } from '@/lib/getRole'
import { MAX_SET_PIECES, SET_PRICE, setProductOf } from '@/lib/order-sets'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const actor = await currentActor()
  if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (await getCurrentRole() === 'viewer') {
    return NextResponse.json({ error: 'Лише перегляд' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as { pieces?: unknown }
  const pieces = Number(body.pieces)
  if (!Number.isInteger(pieces) || pieces < 1 || pieces > MAX_SET_PIECES) {
    return NextResponse.json(
      { error: `Кількість — ціле число від 1 до ${MAX_SET_PIECES}` }, { status: 400 },
    )
  }

  const service = createServiceClient()
  const { data: order } = await service.from('orders')
    .select('id, bitrix_deal_id, deal_title, total, set_pieces')
    .eq('id', id).single()
  if (!order) return NextResponse.json({ error: 'Замовлення не знайдено' }, { status: 404 })

  const product = setProductOf(order.deal_title)
  const price = product ? SET_PRICE[product] : 0
  if (!price) {
    return NextResponse.json({ error: 'Це замовлення не є заявкою на сет' }, { status: 400 })
  }

  const amount = pieces * price
  const { error } = await service.from('orders')
    .update({ set_pieces: pieces, total: amount, updated_at: new Date().toISOString() })
    .eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  /*
   * В угоду — не сума, а сам сет рядком товару; і в замовлення теж.
   *
   * Писати OPPORTUNITY марно: Бітрікс відповідає «готово» й лишає старе
   * число, бо рахує суму з товарів. Поставивши рядок, ми даємо йому те,
   * з чого рахувати, — і заразом номенклатуру для 1С. Позиція
   * замовлення оновлюється разом із ним: бланк друкують з неї, і
   * кількість у ньому має бути та сама, про яку домовились.
   */
  const { ensureSetItem } = await import('@/lib/set-items')
  const pushed = await ensureSetItem(service, id, { pieces })
  const inBitrix = !!order.bitrix_deal_id && !pushed.error

  await logOrderEvent(service, id, 'set_pieces', {
    old: String(order.set_pieces ?? ''),
    new: String(pieces),
    details: { amount, bitrix: inBitrix, error: pushed.error ?? null },
  }, actor)
  await broadcastOrderChange(id, 'status')

  return NextResponse.json({ success: true, pieces, amount, bitrix: inBitrix })
}
