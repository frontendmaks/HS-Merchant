/**
 * Бланк замовлення — у чат складу.
 *
 * Склади листуються в Бітріксі, і бланк має приходити в ту саму стрічку, де
 * йде решта розмови про замовлення, а не в окремий месенджер, який треба
 * окремо відкривати.
 *
 * Поруч із посиланням стоїть номер замовлення — і більше нічого. Самого
 * посилання було замало: у стрічці вони всі однакові, і щоб зрозуміти, про
 * яке замовлення мова, доводилось відкривати кожне. Номер — те єдине, чим
 * їх розрізняють уголос, тож він і стоїть попереду.
 */
import { bitrix } from '@/lib/bitrix'
import { createServiceClient } from '@/lib/supabase/service'
import { setProductOf } from '@/lib/order-sets'

/** Номер ящика в угоді — те саме поле, що заповнює й 1С */
const BOX_NUMBER_FIELD = 'UF_CRM_1607510002583'

type Service = ReturnType<typeof createServiceClient>

export interface Dialog { id: string; title: string }

/** Чати, у яких складається вебхук — з них і обирають чат складу. */
export async function visibleChats(): Promise<Dialog[]> {
  const res = await bitrix<{ items?: unknown[] } | unknown[]>('im.recent.get', {
    SKIP_OPENLINES: 'Y',
  })
  const items = (Array.isArray(res) ? res : res?.items ?? []) as {
    id: string | number; title?: string; type?: string
  }[]

  return items
    .filter(c => c.type === 'chat' && String(c.id).startsWith('chat'))
    .map(c => ({ id: String(c.id), title: c.title ?? String(c.id) }))
}

/**
 * Стадія, на якій бланк потрібен складу.
 *
 * Раніше за неї надсилати нема сенсу: замовлення з сайту ще можуть
 * скасувати або переписати, і склад збирав би те, чого вже немає.
 */
export const PICKING_STAGE = 'Комплектується'

/**
 * Чи почекати з бланком, бо номер ящика ще в дорозі.
 *
 * Номер дає огляд, і він ходить своїм проходом. Замовлення BX-201383
 * прийшло з сайту вже на комплектації: о 12:56:58 бланк пішов у чат, а
 * номер 74 з'явився о 12:57:04 — на шість секунд пізніше. Склад
 * отримав «Замовлення BX-201383» і не мав за чим шукати ящик, хоч у
 * Мерчанті номер уже стояв.
 *
 * Поки огляду не було, чекаємо: той самий прохід, що дасть номер,
 * одразу по тому догнати бланк. Коли огляд уже був, а номера немає —
 * шлемо як є: мовчання гірше за технічне ім'я.
 */
export const holdSheetForNumber = (
  box: number | null | undefined,
  autoDoneAt: string | null | undefined,
): boolean => box == null && !autoDoneAt

/**
 * Реакція на зміну статусу — одна для всіх, хто його міняє.
 *
 * Статус міняють із трьох місць: оператор у Мерчанті, оператор у Бітріксі
 * (а ми бачимо це синхронізацією) і сама CRM. Бланк має піти в усіх трьох
 * випадках, тож правило живе тут, а не в кожному з них.
 */
export async function onStatusChanged(
  service: Service,
  orderId: string,
  status: string | null,
): Promise<{ error?: string }> {
  if (status !== PICKING_STAGE) return {}

  /*
   * Два адресати однієї події.
   *
   * Складу йде бланк, клієнтові — повідомлення, що його замовлення
   * збирають. Це одна й та сама мить, і розводити її по двох місцях
   * означало б рано чи пізно надіслати одне без другого.
   *
   * Клієнта повідомляємо після складу й окремо: якщо в нього немає
   * чату або месенджер мовчить, бланк на склад має піти однаково.
   */
  /*
   * Сет спершу дістає свою позицію.
   *
   * Його заявка приходить порожньою, і бланк без цього рядка — аркуш
   * із порожньою таблицею: склад не знає ні що класти, ні за яким
   * кодом пробивати. Тому не шлемо, поки позиції немає: мовчання тут
   * видно в рядку замовлення, а порожній бланк у чаті — ні.
   */
  const { ensureSetItem } = await import('@/lib/set-items')
  const prepared = await ensureSetItem(service, orderId)
  if (prepared.error) return { error: prepared.error }

  /*
   * Порожнім на склад не їде жодне замовлення.
   *
   * Бланк без позицій — аркуш із порожньою таблицею й «Разом 0 ₴»:
   * комірник не знає ні що класти, ні скільки, і дізнається про це вже
   * від кур'єра. Якщо позицій немає, статус не стає, а оператор бачить
   * причину — її видно одразу, на відміну від бланка в чужому чаті.
   */
  const { count } = await service.from('order_items')
    .select('id', { count: 'exact', head: true })
    .eq('order_id', orderId).eq('removed', false)

  if (!count) {
    return { error: 'У замовленні немає жодної позиції — бланк пішов би порожнім' }
  }

  const sheet = await sendOrderSheet(service, orderId)

  try {
    const { notifyPicking } = await import('@/lib/customer-notify')
    await notifyPicking(service, orderId)
  } catch (e) {
    console.error('notifyPicking failed:', e instanceof Error ? e.message : e)
  }
  return 'error' in sheet ? { error: sheet.error } : {}
}

export async function sendToChat(dialogId: string, text: string): Promise<void> {
  await bitrix('im.message.add', { DIALOG_ID: dialogId, MESSAGE: text })
}

/**
 * Надсилає бланк у чат складу.
 *
 * Замовлення вже прийняте, тож падати через ненайдений чат воно не має — але
 * слід лишається на самому замовленні, щоб було видно, чому в групі порожньо.
 */
export async function sendOrderSheet(
  service: Service,
  orderId: string,
): Promise<{ ok: true } | { error: string }> {
  try {
    const { data: order } = await service
      .from('orders')
      .select('warehouse, share_token, chat_sent_at, manual_number, external_id, bitrix_deal_id, auto_done_at, delivery_date, customer_name, deal_title')
      .eq('id', orderId).single()

    if (!order?.share_token) return { error: 'У замовлення немає бланка' }
    if (order.chat_sent_at) return { ok: true }
    if (!order.warehouse) return { error: 'Склад не визначено' }

    const { data: chat } = await service
      .from('warehouse_chats').select('dialog_id').eq('warehouse', order.warehouse).maybeSingle()

    if (!chat) {
      const error = `Для складу «${order.warehouse}» не вказано чат`
      await service.from('orders').update({ chat_error: error }).eq('id', orderId)
      return { error }
    }

    const base = process.env.NEXT_PUBLIC_APP_URL ?? 'https://hs-merchant.vercel.app'

    /*
     * Номер ящика, а як його ще немає — питаємо в Бітрікса.
     *
     * Бланк іде в чат тієї ж миті, коли замовлення стає на
     * комплектацію, а номер подекуди встигає з'явитись раніше в угоді,
     * ніж у нас: його ставлять у 1С. Тоді в чат летіло технічне
     * «BX-201119», склад шукав ящик за числом і не знаходив — хоч
     * варто було відкрити посилання, і номер був там.
     *
     * Тож перед надсиланням перепитуємо угоду. Технічне ім'я лишається
     * на той випадок, коли числа немає ніде: бланк у чаті потрібніший
     * за красиву назву.
     */
    let box = order.manual_number as number | null

    if (box == null && order.bitrix_deal_id) {
      try {
        const deal = await bitrix<Record<string, unknown>>(
          'crm.deal.get', { ID: order.bitrix_deal_id })
        const fromDeal = Number(deal?.[BOX_NUMBER_FIELD])
        if (Number.isFinite(fromDeal) && fromDeal > 0) {
          box = fromDeal
          // Якщо вже дізнались — хай і в нас буде, а не лише в угоді
          await service.from('orders').update({ manual_number: box }).eq('id', orderId)
        }
      } catch {
        // Мовчання Бітрікса не привід лишати склад без бланка
      }
    }

    /*
     * Номера немає — беремо його просто тут.
     *
     * Доти бланк чекав на огляд, бо номер видавав саме він. Але номер
     * дає не огляд, а журнал, і звернутись до нього може будь-хто
     * кому він потрібен. Чекати на чужий прохід не було жодної
     * причини, крім тієї, що так склалось.
     *
     * Журнал витримує змагання сам: він віддає номер атомарно й
     * повторює спробу, якщо його щойно забрали. Лишається не
     * перебити чужу вже проставлену: пишемо тільки в порожнє поле, і
     * якщо нас випередили — віддаємо взяте назад і беремо те, що
     * проставили до нас.
     */
    if (box == null && order.delivery_date) {
      const { reserveNumber, releaseNumber } = await import('@/lib/manual-register')
      const date = order.delivery_date as string

      const reserved = await reserveNumber(
        service, date, (order.customer_name as string) || 'замовлення з сайту', orderId,
      )

      const { data: claimed } = await service.from('orders')
        .update({ manual_number: reserved.number, number_source: reserved.source })
        .eq('id', orderId).is('manual_number', null)
        .select('manual_number')

      if (claimed?.length) {
        box = reserved.number

        /*
         * Номер одразу в угоду.
         *
         * Поле номера ящика спільне з 1С: коли замовлення стає на
         * комплектацію, число туди ставить і вона. Доки ми своє число
         * тримали лише в себе, воно для 1С не існувало — і за кілька
         * секунд вона вписувала в порожнє поле власне. Так 9 грудня
         * замовлення Меклич Уляни взяло і 64, і 65: на бланку в чаті
         * стояло 64, в угоді з'явилось 65, а 64 лишилось у журналі за
         * ящиком, якого немає.
         *
         * Тепер число стає в угоді тієї ж миті, що й у журналі, — і 1С
         * бачить, що ящик уже названо.
         */
        if (order.bitrix_deal_id) {
          try {
            const { updateDealChecked } = await import('@/lib/bitrix-deal')
            await updateDealChecked(Number(order.bitrix_deal_id), {
              [BOX_NUMBER_FIELD]: String(reserved.number),
            })
          } catch (e) {
            // Бланк важливіший за запис у поле: про розбіжність скаже огляд
            console.error('box number to deal failed:', e instanceof Error ? e.message : e)
          }
        }
      } else {
        await releaseNumber(service, {
          number: reserved.number, date, reason: 'номер уже був проставлений',
        }).catch(() => false)
        const { data: fresh } = await service
          .from('orders').select('manual_number').eq('id', orderId).maybeSingle()
        box = (fresh?.manual_number as number | null) ?? null
      }
    }

    /*
     * Дати не знаємо — номера з журналу не взяти.
     *
     * Тоді лишається старе правило: поки огляду не було, чекаємо, бо
     * дату він може ще й проставити. Після огляду шлемо як є —
     * мовчання гірше за технічне ім'я.
     */
    if (holdSheetForNumber(box, order.auto_done_at as string | null)) {
      return { error: 'Номер ящика ще не присвоєно — бланк піде одразу після огляду' }
    }

    const number = box != null
      ? `№${box}`
      : (order.external_id as string | null) ?? ''

    const { data: claimed, error: claimError } = await service.rpc('merchant_claim_sheet', { p_order_id: orderId })
    if (claimError) throw claimError
    if (!claimed) {
      const { data: delivery } = await service.rpc('merchant_sheet_state', { p_order_id: orderId })
      if (delivery?.state === 'sent') {
        await service.from('orders').update({ chat_sent_at: delivery.created_at, chat_error: null }).eq('id', orderId)
        return { ok: true }
      }
      const error = 'Бланк уже надсилається або потребує перевірки попередньої відправки'
      await service.from('orders').update({ chat_error: error }).eq('id', orderId)
      return { error }
    }

    try {
    /*
     * Сет у чаті називається сетом.
     *
     * Для складу це інша робота: сет збирають з готового переліку, і
     * серед десятків «Замовлення №…» його треба впізнати з першого
     * погляду, а не відкривши бланк. Слово стоїть попереду числа —
     * там, де око шукає.
     */
    const kind = setProductOf(order.deal_title as string | null) ? 'СЕТ' : 'Замовлення'

    await sendToChat(
      chat.dialog_id as string,
      `${kind} ${number}: ${base}/zamovlennya/${order.share_token}`.replace('  ', ' '),
    )

    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      await service.rpc('merchant_finish_sheet', { p_order_id: orderId, p_error: message })
      throw new Error('Відправку бланка не підтверджено. Перевірте чат складу перед повторенням: ' + message)
    }
    const { error: finishError } = await service.rpc('merchant_finish_sheet', { p_order_id: orderId })
    if (finishError) throw finishError

    await service.from('orders')
      .update({ chat_sent_at: new Date().toISOString(), chat_error: null })
      .eq('id', orderId)

    return { ok: true }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    await service.from('orders').update({ chat_error: error }).eq('id', orderId)
    return { error }
  }
}
