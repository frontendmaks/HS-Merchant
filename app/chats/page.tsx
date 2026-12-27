import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { getCurrentRole, canAccess } from '@/lib/getRole'
import { CHANNEL_LABEL, markRead, type Thread, type Message, type Channel } from '@/lib/chats'
import ChatsClient, { type OrderLink } from './ChatsClient'
import { promChatProducts, promProductRef, rozetkaChatProduct, type ChatProduct } from '@/lib/chat-products'
import { marketNumberLabel } from '@/lib/order-source'

export const dynamic = 'force-dynamic'

/**
 * Чати з покупцями.
 *
 * Канали різні, робота однакова — тож і список один, з позначкою, звідки
 * прийшло. Канал, до якого немає доступу, у списку не вдає порожнечу:
 * про нього сказано окремо.
 */
export default async function ChatsPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string }>
}) {
  const role = await getCurrentRole()
  if (!canAccess('chats', role)) redirect('/')

  const { id } = await searchParams
  const service = createServiceClient()

  const { data: threads } = await service
    .from('chat_threads')
    .select('id, channel, external_id, customer_name, customer_phone, last_message_at, last_message, unread, closed_at, subject, order_id, meta')
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(100)

  const list = (threads ?? []) as unknown as Thread[]
  const picked = id && list.some(t => t.id === id) ? id : list[0]?.id ?? null

  let messages: Message[] = []
  const orderLinks: Record<string, OrderLink> = {}
  let threadOrder: OrderLink | null = null
  const products: Record<string, ChatProduct> = {}
  let threadProduct: ChatProduct | null = null
  if (picked) {
    const { data } = await service
      .from('chat_messages')
      .select('id, direction, body, author_name, sent_at, error')
      .eq('thread_id', picked)
      .order('sent_at')
      .limit(200)
    messages = (data ?? []) as unknown as Message[]

    /*
     * Замовлення, про які розмова: щоб відповідати, дивлячись у нього.
     *
     * Prom кладе в розмову картку замовлення — у нас вона стає рядком
     * «Питання щодо замовлення №…». Номер у ній майданчиковий, а
     * переглядати замовлення треба в нас, тож зводимо його з нашим.
     */
    const open0 = list.find(t => t.id === picked)
    const promNumbers = open0?.channel === 'prom'
      ? [...new Set(messages.flatMap(m => [...m.body.matchAll(/замовлення №(\d+)/g)].map(x => x[1])))]
      : []
    const external = promNumbers.map(n => `PR-${n}`)
    const { data: orders } = (external.length || open0?.order_id)
      ? await service.from('orders')
          .select('id, external_id, platform, market_number, order_date')
          .or([
            external.length ? `external_id.in.(${external.join(',')})` : '',
            open0?.order_id ? `id.eq.${open0.order_id}` : '',
          ].filter(Boolean).join(','))
      : { data: [] }
    for (const o of orders ?? []) {
      const link: OrderLink = {
        label: marketNumberLabel(o.platform as string, o.market_number as number | null)
          ?? (o.external_id as string),
        href: `/orders/marketplaces?month=${String(o.order_date).slice(0, 7)}`
          + `&search=${encodeURIComponent(o.external_id as string)}`,
      }
      orderLinks[(o.external_id as string).replace(/^PR-/, '')] = link
      if (o.id === open0?.order_id) threadOrder = link
    }

    /*
     * Товари, про які питають.
     *
     * Покупець пише з картки товару, і майданчик кладе в розмову лише
     * свій номер. Оператор за ним не знаходив нічого й перепитував
     * клієнта, що це за товар. Тепер картка називає товар і веде на нього.
     */
    if (open0?.channel === 'prom') {
      const ids = [...new Set(messages.map(m => promProductRef(m.body))
        .filter((v): v is string => !!v))]
      for (const [id, p] of await promChatProducts(service, ids)) products[id] = p
    }
    if (open0?.channel === 'rozetka') {
      threadProduct = await rozetkaChatProduct(
        service, (open0.meta as { item_id?: number | null } | null)?.item_id)
    }

    // Відкрили — отже, прочитали: лічильник у меню має згаснути
    const open = list.find(t => t.id === picked)
    if (open && open.unread > 0) {
      await markRead(service, picked)
      open.unread = 0
    }
  }

  /* Канали, яких ще немає: мовчазна порожнеча читається як поломка */
  const missing: { channel: Channel; why: string }[] = []
  const { data: integrations } = await service
    .from('integrations').select('key, enabled')
  const on = new Set((integrations ?? []).filter(i => i.enabled).map(i => i.key as string))

  if (!on.has('telegram')) missing.push({ channel: 'telegram', why: 'бота не під’єднано' })
  missing.push({ channel: 'viber', why: 'потрібен бізнес-акаунт Viber' })

  return (
    <div className="bg-zinc-950 text-white space-y-4">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">Чати</h1>
        <p className="text-zinc-400 text-sm mt-0.5">
          Повідомлення покупців з Rozetka, Prom і Telegram — прочитати й відповісти
        </p>
      </div>

      {missing.length > 0 && (
        <div className="text-xs text-zinc-500">
          Недоступні канали:{' '}
          {missing.map(m => `${CHANNEL_LABEL[m.channel]} (${m.why})`).join(' · ')}
        </div>
      )}

      <ChatsClient threads={list} picked={picked} messages={messages}
        orderLinks={orderLinks} threadOrder={threadOrder}
        products={products} threadProduct={threadProduct} />
    </div>
  )
}
