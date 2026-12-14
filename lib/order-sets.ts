/**
 * Сети з сайту — заявки, які спершу обдзвонюють, а вже потім везуть.
 *
 * Сайт заводить їх як передзамовлення без жодної позиції: у Бітріксі це
 * угода «Передзамовлення <ім'я> - Різдвяний сет» (чи «Новорічний сет») і сума. Товару сету в
 * каталозі Бітрікса немає, тож упізнати його можна лише за назвою угоди.
 *
 * Поки оператор не підтвердив заявку, вона живе лише у власному списку:
 * у загальну чергу дня її не пускаємо, номер ящика не видаємо, бланк на
 * склад не шлемо. Дата в ній стоїть «завтра» лише тому, що форма сайту
 * не вміє інакше, — з клієнтом про день ще ніхто не говорив.
 */

/** Назви сетів так, як вони стоять у назві угоди */
export const SET_PRODUCTS = ['Різдвяний сет', 'Новорічний сет'] as const

/** Ціна одного сету — щоб з суми угоди показати, скільки їх замовили */
export const SET_PRICE: Record<string, number> = {
  'Різдвяний сет': 3290,
  'Новорічний сет': 4290,
}

/**
 * Скільки сетів у заявці і на яку суму.
 *
 * Позицій у такій угоді немає зовсім, а поле суми Бітрікс здебільшого
 * лишає нулем — там стоїть число лише тоді, коли менеджер проставив його
 * руками. Через це список показував «0 ₴» навпроти майже кожної заявки,
 * а підсумок зводився до суми тих двох-трьох, де число випадково було.
 *
 * Тому: кількість беремо з суми угоди, коли вона є (інакше заявка на один
 * сет), а суму — більше з двох: що стоїть в угоді й скільки ці сети
 * коштують за прайсом. Так нуль підтягується до ціни сету, а доплата,
 * яку менеджер дописав руками (пакування, доставка), не зникає.
 */
export type SetOrder = {
  deal_title?: string | null
  total?: number | null
  /** Кількість, яку оператор уточнив у розмові; null — рахуємо з суми */
  set_pieces?: number | null
}

/** Більше за стільки сетів в одну заявку не беруть — захист від зайвого нуля */
export const MAX_SET_PIECES = 99

export function setPieces(o: SetOrder): number {
  /*
   * Домовлене в розмові важить більше за суму угоди: клієнт замовив один
   * сет на сайті, а по телефону вирішив узяти три — і в угоді далі стоїть
   * ціна одного, бо поле суми в цій воронці Бітрікс через API не міняє.
   */
  if (o.set_pieces) return o.set_pieces
  const price = SET_PRICE[setProductOf(o.deal_title) ?? '']
  return price && o.total ? Math.max(1, Math.round(o.total / price)) : 1
}

export function setAmount(o: SetOrder): number {
  const price = SET_PRICE[setProductOf(o.deal_title) ?? '']
  if (!price) return o.total ?? 0
  /*
   * Уточнену кількість рахуємо просто за прайсом. Інакше заявка, в якій
   * кількість зменшили (було два сети, лишили один), показувала б стару,
   * більшу суму з угоди — і підсумок дня брехав би на користь складу.
   */
  if (o.set_pieces) return o.set_pieces * price
  return Math.max(o.total ?? 0, setPieces(o) * price)
}

/**
 * Кожен сет — окремий список: оператори обдзвонюють їх окремо, і
 * плутати, хто що замовив, не можна. Ключ стоїть в адресі сторінки.
 */
export const SET_LISTS: { key: string; product: (typeof SET_PRODUCTS)[number] }[] = [
  { key: 'rizdvo', product: 'Різдвяний сет' },
  { key: 'novyi-rik', product: 'Новорічний сет' },
]

/** Відбір у PostgREST лише одного сету */
export const setFilter = (product: string) => `deal_title.ilike."*${product}*"`

export type CallStatus = 'no_answer' | 'confirmed' | 'declined'

export const CALL_LABEL: Record<CallStatus, string> = {
  no_answer: 'Не додзвонились',
  confirmed: 'Підтверджено',
  declined: 'Відмова',
}

/** Який сет у цій угоді, якщо це сет */
export function setProductOf(title: string | null | undefined): string | null {
  const t = (title ?? '').toLowerCase()
  return SET_PRODUCTS.find(p => t.includes(p.toLowerCase())) ?? null
}

/**
 * Чи тримати замовлення поза загальною чергою.
 *
 * Сет іде в загальну чергу лише після підтвердження: тоді в нього вже є
 * погоджений день, і склад має збирати його, як будь-яке інше.
 */
export function heldAsSet(o: { deal_title?: string | null; call_status?: string | null }): boolean {
  return setProductOf(o.deal_title) != null && o.call_status !== 'confirmed'
}

/**
 * Той самий відбір у PostgREST — «не сет, або сет уже підтверджений».
 *
 * Фільтр саме в запиті, а не після нього: черга огляду бере порцію з
 * початку, і непідтверджені сети, відсіяні вже в пам'яті, стояли б там
 * вічно й не пускали нових замовлень.
 */
export const NOT_HELD_SET_FILTER = [
  'deal_title.is.null',
  'call_status.eq.confirmed',
  `and(${SET_PRODUCTS.map(p => `deal_title.not.ilike."*${p}*"`).join(',')})`,
].join(',')
