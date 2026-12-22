/**
 * Результат дзвінка по сету з сайту.
 *
 * «Не додзвонились» — лише помітка, замовлення лишається в списку сетів.
 * «Підтверджено» — разом із днем, про який домовились: дата йде і в
 * Мерчант, і в угоду, а сет повертається в загальну чергу, де його
 * оглянуть, дадуть номер ящика й відправлять на склад, як звичайне
 * замовлення. Без дати підтвердження не приймаємо: інакше огляд узяв би
 * заглушку форми сайту («завтра») за справжній день.
 *
 * Період і склад беремо, коли вони вже відомі: склад виходить з адреси
 * сам, а годину оператор проставляє потім, окремим дзвінком. Без них
 * картка просто чекає в «Нових замовленнях» — саме по них вона
 * знаходить свою комплектацію, а бланк — чат складу.
 * «Відмова» — замовлення й угода скасовуються.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { currentActor, logOrderEvent } from '@/lib/order-events'
import { broadcastOrderChange } from '@/lib/order-broadcast'
import { FIELD, WAREHOUSE_ID, updateDealChecked } from '@/lib/bitrix-deal'
import { slotId } from '@/lib/bitrix-slots'
import { windowsFrom } from '@/lib/delivery-slots'
import { loadShopHours } from '@/lib/shop-hours'
import { loadPeriods, labelsFor } from '@/lib/delivery-periods'
import { resolveAddress } from '@/lib/delivery-zones'
import { stageId } from '@/lib/bitrix-stages'
import { getCurrentRole } from '@/lib/getRole'
import { setPieces, type CallStatus } from '@/lib/order-sets'

const STATUSES: CallStatus[] = ['no_answer', 'confirmed', 'declined']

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

  const body = (await req.json().catch(() => ({}))) as {
    status?: string | null; date?: string; slot?: string; warehouse?: string | null
  }
  const status = body.status ?? null
  if (status !== null && !STATUSES.includes(status as CallStatus)) {
    return NextResponse.json({ error: 'Невідомий результат дзвінка' }, { status: 400 })
  }

  const service = createServiceClient()
  const { data: order } = await service.from('orders')
    .select('id, bitrix_deal_id, call_status, delivery_date, delivery_slot, warehouse, address, status, deal_title, total, set_pieces')
    .eq('id', id).single()
  if (!order) return NextResponse.json({ error: 'Замовлення не знайдено' }, { status: 404 })

  const now = new Date().toISOString()
  const patch: Record<string, unknown> = {
    call_status: status, called_at: status ? now : null, called_by: status ? actor.name : null,
    updated_at: now,
  }
  const deal: Record<string, unknown> = {}

  if (status === 'confirmed') {
    const date = (body.date ?? '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: 'Вкажіть день доставки, про який домовились' }, { status: 400 })
    }
    patch.delivery_date = date
    /*
     * Кількість записуємо числом, поки вона ще відома.
     *
     * Доти її тримала лише сума угоди — а Бітрікс на першій же нашій
     * правці перераховує суму з товарів, яких у заявці немає, і
     * ставить нуль. Так у шістдесяти чотирьох підтверджених заявках
     * сума стала нульовою, і кількість у них вирахувати вже нема з
     * чого: будь-яке замовлення виглядає як один сет.
     */
    patch.set_pieces = setPieces(order)
    /* Огляд іще не бачив цього замовлення як справжнього — нехай погляне */
    patch.auto_done_at = null
    patch.auto_problem = null
    deal[FIELD.deliveryDate] = `${date}T03:00:00+03:00`

    /*
     * Разом із днем — склад і період.
     *
     * Без них сет лишається заявкою, а не замовленням: картка в Трелло
     * не має куди поїхати (розкладає її `spreadToPicking`, і вона бере
     * саме склад і період), бланк не знає, у чий чат іти, а в угоді
     * стоїть порожнє вікно. Про них домовляються тим самим дзвінком,
     * що й про день, тож і питаємо все разом.
     */
    const chosen = (body.warehouse ?? '').trim() || null
    let warehouse = chosen || (order.warehouse as string | null) || null

    /* Складу не назвали — беремо той, що виходить за адресою */
    if (!warehouse && order.address) {
      try {
        const zone = await resolveAddress(service, order.address as string, date)
        warehouse = zone.warehouse ?? null
      } catch {
        /* Мовчання довідника адрес — не привід не підтвердити: склад оберуть руками */
      }
    }

    if (warehouse) {
      patch.warehouse = warehouse
      /* Обраний людиною склад більше не перебиваємо картою — див. `warehouseInPlay` */
      if (chosen) patch.warehouse_pinned = true
      deal[FIELD.warehouse] = WAREHOUSE_ID[warehouse] ?? ''
    }

    /*
     * Період — коли він уже відомий, і не раніше.
     *
     * Про день домовляються в першій же розмові, а про годину — потім,
     * ближче до дня доставки, окремим дзвінком. Вимагати період одразу
     * означало б не дати підтвердити заявку, у якій усе інше вже
     * з'ясовано. Доти картка чекає в «Нових замовленнях»: без періоду
     * їй однаково нема в якому рядку комплектації стати.
     */
    const slot = (body.slot ?? '').trim()
    if (slot) {
      const [hours, periods] = await Promise.all([loadShopHours(service), loadPeriods(service)])
      const windows = windowsFrom(labelsFor(hours, periods, warehouse))

      if (!windows.some(w => w.label === slot)) {
        return NextResponse.json({
          error: `Склад «${warehouse ?? '—'}» не возить у період ${slot}`
            + ` — у нього ${windows.map(w => w.label).join(', ')}`,
        }, { status: 400 })
      }

      patch.delivery_slot = slot
      deal[FIELD.deliverySlot] = await slotId(slot)
    }
  }

  if (status === 'declined') {
    patch.status = 'Скасовано'
    patch.cancel_reason = 'Відмова під час дзвінка по сету'
    const canceled = stageId('Скасовано')
    if (canceled) deal.STAGE_ID = canceled
  }

  /* Угоду правимо першою: якщо Бітрікс відмовить, Мерчант не розійдеться з ним */
  if (order.bitrix_deal_id && Object.keys(deal).length) {
    try {
      await updateDealChecked(Number(order.bitrix_deal_id), deal)
    } catch (e) {
      return NextResponse.json({
        error: `Бітрікс не прийняв зміну: ${e instanceof Error ? e.message : String(e)}`,
      }, { status: 502 })
    }
  }

  const { error } = await service.from('orders').update(patch).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  /*
   * Позиція — після правки полів, не до неї.
   *
   * Саме правка полів і обнуляє суму: Бітрікс перераховує її з
   * товарів. Поставивши рядок після, ми лишаємо в угоді і день, і
   * справжню суму — стільки сетів, скільки домовились.
   *
   * Той самий рядок іде в замовлення: бланк читає позиції, і без нього
   * друкується аркуш із порожньою таблицею й «Разом 0 ₴».
   */
  let dealWarning: string | null = null
  if (status === 'confirmed') {
    const { ensureSetItem } = await import('@/lib/set-items')
    const prepared = await ensureSetItem(service, id, { pieces: setPieces(order) })
    if (prepared.error) dealWarning = prepared.error
  }

  await logOrderEvent(service, id, 'set_call',
    { old: order.call_status, new: status, details: {
      date: patch.delivery_date ?? null,
      slot: patch.delivery_slot ?? null,
      warehouse: patch.warehouse ?? null,
    } }, actor)
  await broadcastOrderChange(id, 'status')

  return NextResponse.json({ success: true, warning: dealWarning })
}
