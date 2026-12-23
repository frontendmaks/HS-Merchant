/**
 * Статус замовлення — назад на сайт, у кабінет покупця.
 *
 * Досі статус жив у двох місцях із трьох: Мерчант і Бітрікс знали одне
 * й те саме, а сайт лишався з тим станом, у якому замовлення
 * народилось. Покупець, зайшовши в кабінет, бачив «В обробці» навіть
 * тоді, коли замовлення вже спакували й повезли.
 *
 * Словник у сайту свій, але зібраний з наших же станів: «Комплектується»,
 * «Спаковано», «В дорозі» вже є серед статусів WooCommerce — колись їх
 * туди й додали під цю воронку. Тому переносити нема чого вигадувати:
 * кожному стану відповідає рівно один.
 *
 * Листів ми не шлемо й не вимикаємо — це справа сайту. Але знати, за
 * якими станами WooCommerce пише покупцеві сам, треба: поки ті листи
 * увімкнені, перенос цих станів означає лист клієнтові. Тому поруч із
 * назвою стоїть ознака `writes`, а сам перенос доти працює лише на
 * тих, кого названо в налаштуванні.
 */
import { createServiceClient } from '@/lib/supabase/service'
import { getSetting } from '@/lib/settings'
import { logOrderEvent } from '@/lib/order-events'

type Service = ReturnType<typeof createServiceClient>

/** Стан у Мерчанті → стан на сайті; `writes` — чи пише сайт листа покупцеві */
export const SITE_STATUS: Record<string, { slug: string; writes: boolean }> = {
  'Очікування оплати':        { slug: 'pending',    writes: false },
  'В обробці':                { slug: 'processing', writes: true },
  'Комплектується':           { slug: 'on-hold',    writes: true },
  'Спаковано':                { slug: 'packed',     writes: false },
  'В дорозі':                 { slug: 'in-way',     writes: false },
  'В обробці (списано кошти)': { slug: 'paid',      writes: false },
  'Виконано':                 { slug: 'completed',  writes: true },
  'Скасовано':                { slug: 'cancelled',  writes: false },
  'Повернено':                { slug: 'refunded',   writes: true },
  'Не вдалося':               { slug: 'failed',     writes: false },
  /*
   * ПЕРЕДЗАМОВЛЕННЯ на сайті немає.
   *
   * Це наш внутрішній стан — замовлення прийняте на майбутній день і
   * чекає свого ранку. Покупцеві воно виглядає як звичайне прийняте
   * замовлення, тож на сайті лишаємо те, що там стоїть.
   */
}

export const siteSlug = (status: string | null | undefined) =>
  SITE_STATUS[(status ?? '').trim()]?.slug ?? null

/** Чи сайт напише покупцеві лист, коли поставити цей стан */
export const siteWrites = (status: string | null | undefined) =>
  !!SITE_STATUS[(status ?? '').trim()]?.writes

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')

/**
 * Чи переносимо статус цього замовлення.
 *
 * Поки налаштування стоїть у «test», переносимо лише для названих
 * телефонів — щоб побачити все на своєму замовленні, перш ніж це
 * побачать покупці. «off» вимикає перенос зовсім, «all» вмикає всім.
 */
export async function pushAllowed(
  service: Service,
  phone: string | null | undefined,
): Promise<boolean> {
  const mode = await getSetting(service, 'site_status_push')
  if (mode === 'all') return true
  if (mode !== 'test') return false

  const mine = digits(phone)
  if (!mine) return false

  const phones = await getSetting(service, 'site_status_push_phones')
  return (phones as string[]).some(p => {
    const theirs = digits(p)
    /* Той самий номер буває записаний і з кодом країни, і без */
    return theirs.length >= 9 && (mine.endsWith(theirs) || theirs.endsWith(mine))
  })
}

interface Pushed {
  /** Стан, який став на сайті */
  sent?: string
  /** Чому нічого не робили — для журналу, не для помилки */
  skipped?: string
  error?: string
}

/**
 * Переносить поточний статус замовлення на сайт.
 *
 * Номер замовлення на сайті шукаємо один раз і запам'ятовуємо: далі
 * це один запит замість перебору дня. Ключ угоди (`wc_order_…`)
 * лишається запасним шляхом для замовлень, де сайт не поклав у себе
 * номера угоди.
 */
export async function pushStatusToSite(
  service: Service,
  orderId: string,
  actor: { id: string; name: string } | null = null,
): Promise<Pushed> {
  const { data: order } = await service.from('orders')
    .select('id, platform, status, customer_phone, bitrix_deal_id, site_order_id, site_status, order_date, created_at')
    .eq('id', orderId).maybeSingle()

  if (!order) return { skipped: 'замовлення не знайдено' }
  if (order.platform !== 'site') return { skipped: 'не з сайту' }

  const slug = siteSlug(order.status as string)
  if (!slug) return { skipped: `стан «${order.status}» на сайті не показують` }
  if (order.site_status === slug) return { skipped: 'на сайті вже цей стан' }

  const { wcConfigured, wcOrderOfDeal, wcOrderStatus, wcSetStatus } = await import('@/lib/wc-order')
  if (!wcConfigured()) return { error: 'WooCommerce не налаштовано' }

  if (!await pushAllowed(service, order.customer_phone as string | null)) {
    return { skipped: 'перенос статусів для цього замовлення вимкнено' }
  }

  let siteId = Number(order.site_order_id ?? 0)
  if (!siteId) {
    const dealId = Number(order.bitrix_deal_id ?? 0)
    if (!dealId) return { skipped: 'замовлення без угоди — на сайті його не знайти' }

    const day = (order.order_date as string | null)
      ?? String(order.created_at ?? '').slice(0, 10)
    const found = await wcOrderOfDeal(dealId, null, day)
    if (!found) return { skipped: 'на сайті такого замовлення не знайшли' }

    siteId = found.id
    await service.from('orders').update({ site_order_id: siteId }).eq('id', orderId)
    if (found.status === slug) {
      await service.from('orders').update({ site_status: slug }).eq('id', orderId)
      return { skipped: 'на сайті вже цей стан' }
    }
  } else {
    /* Стан могли змінити й на самому сайті — зайвий запис нічого не дає */
    const now = await wcOrderStatus(siteId)
    if (now === slug) {
      await service.from('orders').update({ site_status: slug }).eq('id', orderId)
      return { skipped: 'на сайті вже цей стан' }
    }
  }

  const res = await wcSetStatus(siteId, slug)
  if ('error' in res) return { error: res.error }

  await service.from('orders')
    .update({ site_status: res.status, site_status_at: new Date().toISOString() })
    .eq('id', orderId)

  await logOrderEvent(service, orderId, 'site_status',
    { old: (order.site_status as string | null) ?? null, new: res.status,
      details: { site_order_id: siteId, writes_email: siteWrites(order.status as string) } },
    actor)

  return { sent: res.status }
}
