/**
 * Скільки сетів у заявці — уточнення після розмови з клієнтом.
 *
 * На сайті клієнт замовляє один сет, а в розмові домовляється інакше
 * («вирішили брати три»). Позицій у такій угоді немає зовсім, тож
 * кількість нема де правити: єдиний слід — сума угоди, а її Бітрікс у
 * цій воронці через API не міняє (відповідає «готово» й лишає старе
 * число). Тому домовлене тримаємо в себе, а в угоду суму лише
 * пробуємо записати й чесно кажемо, якщо вона там не змінилась:
 * менеджер у CRM має знати, що число застаріло.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { currentActor, logOrderEvent } from '@/lib/order-events'
import { broadcastOrderChange } from '@/lib/order-broadcast'
import { bitrix } from '@/lib/bitrix'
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
   * Сума в угоді — спроба, а не умова. Вона може не записатись, і це не
   * привід не зберегти домовлене: везти все одно будемо стільки, скільки
   * сказав клієнт. Тому звіряємо результат і повертаємо його в підказку.
   */
  let inBitrix = false
  if (order.bitrix_deal_id) {
    try {
      await bitrix('crm.deal.update', {
        id: Number(order.bitrix_deal_id),
        fields: { OPPORTUNITY: amount },
      })
      const after = await bitrix<{ OPPORTUNITY?: string }>('crm.deal.get', {
        ID: Number(order.bitrix_deal_id),
      })
      inBitrix = Math.round(Number(after?.OPPORTUNITY ?? 0)) === Math.round(amount)
    } catch {
      inBitrix = false
    }
  }

  await logOrderEvent(service, id, 'set_pieces', {
    old: String(order.set_pieces ?? ''),
    new: String(pieces),
    details: { amount, bitrix: inBitrix },
  }, actor)
  await broadcastOrderChange(id, 'status')

  return NextResponse.json({ success: true, pieces, amount, bitrix: inBitrix })
}
