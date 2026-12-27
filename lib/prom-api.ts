/**
 * Prom.ua — публічне API продавця.
 *
 * Головна відмінність від Rozetka, і на ній тримається вся інтеграція:
 * **через API товар створити не можна**. Довідка Prom каже прямо —
 * «додати товари вручну або через імпорт; оновлювати існуючі товари
 * також можна за API». Тобто API вміє читати й правити те, що вже є,
 * а заводяться товари імпортом файлу або посилання на фід.
 *
 * Тому тут немає нічого схожого на items-create: заведення асортименту
 * робить фід (lib/prom-feed.ts), а це — ціни, залишки й замовлення.
 *
 * Токен постійний, живе рік і лежить у PROM_TOKEN. Генерується в
 * кабінеті: Налаштування → Управління API-токенами.
 */
const BASE = process.env.PROM_BASE || 'https://my.prom.ua/api/v1'

import { isTest, heldBack } from '@/lib/env-mode'

async function prom<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (isTest && method !== 'GET') {
    heldBack('Prom', `${method} ${path}`, body)
    return {} as T
  }

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.PROM_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.error) {
    throw new Error(`Prom API ${res.status}: ${data?.error ?? JSON.stringify(data).slice(0, 300)}`)
  }
  return data as T
}

export interface PromOrder {
  id: number
  date_created: string
  date_modified: string | null
  client_first_name: string | null
  client_last_name: string | null
  client_second_name: string | null
  phone: string | null
  email: string | null
  delivery_option: { id: number; name: string } | null
  delivery_address: string | null
  delivery_cost: number | null
  payment_option: { id: number; name: string } | null
  price: string | number | null
  full_price: string | number | null
  client_notes: string | null
  status: string
  status_name: string | null
  cancellation: { reason?: string | null; text?: string | null } | null
  /** Комісія Prom за замовлення. На скасованих її повертають */
  cpa_commission: { amount: string | number | null; is_refunded?: boolean } | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  products: any[]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any
}

export interface PromProduct {
  id: number
  external_id: string | null
  name: string
  sku: string | null
  presence: string
  price: number | string | null
  status: string
  quantity_in_stock: number | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any
}

/**
 * Сторінками, через last_id.
 *
 * Prom не має номерів сторінок: наступна порція береться від
 * останнього побаченого id. Без цього видно лише перші сто.
 */
async function paged<T extends { id: number }>(
  path: string, key: string, limit = 100, cap = 5000,
): Promise<T[]> {
  const out: T[] = []
  let lastId = 0
  for (;;) {
    const sep = path.includes('?') ? '&' : '?'
    const page = await prom<Record<string, T[]>>(
      'GET', `${path}${sep}limit=${limit}${lastId ? `&last_id=${lastId}` : ''}`)
    const rows = page[key] ?? []
    out.push(...rows)
    if (rows.length < limit || out.length >= cap) break
    lastId = rows[rows.length - 1].id
  }
  return out
}

/**
 * Замовлення, **змінені** з цієї дати (YYYY-MM-DD). Без дати — всі.
 *
 * Саме змінені, а не створені. `date_from` фільтрує за датою створення, і
 * на ньому прохід втрачав усе, що міняється пізніше: одне замовлення
 * створили 28 серпня, а скасували 10 жовтня — за `date_from` ми б про це
 * не дізнались ніколи, бо день створення давно позаду. Статуси в панелі
 * просто застигали такими, якими приїхали першого разу.
 *
 * `last_modified_from` Prom перевіряє по-справжньому: на неправильну дату
 * відповідає «Incorrect datetime format», а не мовчазним списком усього.
 */
export async function promOrders(since?: string): Promise<PromOrder[]> {
  return paged<PromOrder>(
    `/orders/list${since ? `?last_modified_from=${since}` : ''}`, 'orders')
}

export async function promOrder(id: number): Promise<PromOrder> {
  const r = await prom<{ order: PromOrder }>('GET', `/orders/${id}`)
  return r.order
}

export async function promProducts(): Promise<PromProduct[]> {
  return paged<PromProduct>('/products/list', 'products')
}

/**
 * Один товар за номером Prom.
 *
 * Потрібен там, де номер приходить ззовні, — у чаті покупець пише з
 * картки товару, і майданчик називає лише його номер. Тягти ради одного
 * номера весь список у кілька тисяч товарів означало б чекати хвилину.
 */
export async function promProduct(id: number): Promise<PromProduct> {
  const r = await prom<{ product: PromProduct }>('GET', `/products/${id}`)
  return r.product
}

/** Статус замовлення. Prom приймає список id одним викликом. */
export async function promSetOrderStatus(
  ids: number[], status: string, cancellationReason?: string,
): Promise<void> {
  await prom('POST', '/orders/set_status', {
    ids, status,
    ...(cancellationReason ? { cancellation_reason: cancellationReason } : {}),
  })
}

/**
 * Ціна й залишок наявних товарів.
 *
 * Той самий виклик правит і ціну, і наявність, і кількість — і це
 * єдине, що ми через API змінюємо: решта картки приїжджає фідом, і
 * правити її ще й тут означало б два господарі в одного поля.
 */
export interface PromPriceUpdate {
  id: number
  price?: number
  presence?: 'available' | 'not_available'
  quantity_in_stock?: number
}

/**
 * Номер накладної — на замовлення в Prom.
 *
 * Без нього покупець на Prom не бачить, де його посилка: в замовленні
 * `declaration_number: null`, хоч накладна давно створена й лежить у нас.
 * Доти ми його туди не віддавали зовсім — `pushTtnToMarketplace` мовчки
 * повертав успіх для всього, що не МауДау й не Rozetka.
 *
 * Службу доставки Prom вимагає назвати окремо і приймає рівно чотири:
 * nova_poshta, ukrposhta, meest, rozetka_delivery.
 */
export const PROM_DELIVERY_TYPES = ['nova_poshta', 'ukrposhta', 'meest', 'rozetka_delivery']

export async function promSetDeclaration(
  orderId: number, declarationId: string, deliveryType: string,
): Promise<void> {
  const r = await prom<{ status?: string; message?: string }>(
    'POST', '/delivery/save_declaration_id',
    { order_id: orderId, declaration_id: declarationId, delivery_type: deliveryType },
  )
  /* Prom відповідає двомастами й на відмову теж — помилка живе в тілі */
  if (r?.status === 'error') {
    throw new Error(`Prom не взяв накладну: ${r.message ?? JSON.stringify(r).slice(0, 200)}`)
  }
}

export async function promUpdateProducts(items: PromPriceUpdate[]): Promise<number> {
  if (!items.length) return 0
  const r = await prom<{ processed_ids?: number[] }>('POST', '/products/edit', items)
  return r.processed_ids?.length ?? items.length
}

/* ── Чат ───────────────────────────────────────────────────────────────
 * Розмови покупців із магазином. Кімнату Prom знає за `ident`
 * («<покупець>_<магазин>_buyer»): ним і відповідають, і фільтрують історію.
 * Час у відповідях — UTC без позначки зони, як і в замовленнях. */

export interface PromChatRoom {
  id: string
  ident: string
  status: string
  buyer_client_id: number
  last_message_id: number
  date_sent: string
}

export interface PromChatMessage {
  id: number
  room_ident: string
  body: string | null
  date_sent: string
  /** message — текст; context — картка товару чи замовлення, з якої почали */
  type: string
  /** new — ще не прочитане */
  status: string
  context_item_id: number | null
  context_item_type: string | null
  user_name: string | null
  user_phone: string | null
  /** true — це написали ми */
  is_sender: boolean
}

interface PromChatAnswer<T> { status?: string; message?: unknown; data?: T }

/** Prom про помилку чату каже статусом у тілі, а не кодом відповіді */
function chatData<T>(answer: PromChatAnswer<T>, what: string): T {
  if (answer.status === 'error' || !answer.data) {
    throw new Error(`Prom ${what}: ${JSON.stringify(answer.message ?? answer).slice(0, 300)}`)
  }
  return answer.data
}

export async function promChatRooms(): Promise<PromChatRoom[]> {
  const a = await prom<PromChatAnswer<{ rooms: PromChatRoom[] }>>('GET', '/chat/rooms?limit=100')
  return chatData(a, 'розмови').rooms ?? []
}

export async function promChatMessages(roomIdent: string): Promise<PromChatMessage[]> {
  const a = await prom<PromChatAnswer<{ messages: PromChatMessage[] }>>(
    'GET', `/chat/messages_history?room_ident=${encodeURIComponent(roomIdent)}&limit=100`)
  return chatData(a, 'повідомлення').messages ?? []
}

export async function promChatSend(roomIdent: string, body: string): Promise<void> {
  const a = await prom<PromChatAnswer<unknown>>('POST', '/chat/send_message', { room_ident: roomIdent, body })
  // Тестовий режим повертає порожню відповідь: надсилання притримане, це не помилка
  if (a && Object.keys(a).length) chatData(a, 'відповідь')
}

export async function promChatMarkRead(roomIdent: string, messageId: number): Promise<void> {
  await prom('POST', '/chat/mark_message_read', { room_ident: roomIdent, message_id: messageId })
}
