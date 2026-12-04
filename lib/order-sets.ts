/**
 * Сети з сайту — заявки, які спершу обдзвонюють, а вже потім везуть.
 *
 * Сайт заводить їх як передзамовлення без жодної позиції: у Бітріксі це
 * угода «Передзамовлення <ім'я> - Різдвяний сет» і сума. Товару сету в
 * каталозі Бітрікса немає, тож упізнати його можна лише за назвою угоди.
 *
 * Поки оператор не підтвердив заявку, вона живе лише у власному списку:
 * у загальну чергу дня її не пускаємо, номер ящика не видаємо, бланк на
 * склад не шлемо. Дата в ній стоїть «завтра» лише тому, що форма сайту
 * не вміє інакше, — з клієнтом про день ще ніхто не говорив.
 */

/** Назви сетів так, як вони стоять у назві угоди */
export const SET_PRODUCTS = ['Різдвяний сет'] as const

/** Ціна одного сету — щоб з суми угоди показати, скільки їх замовили */
export const SET_PRICE: Record<string, number> = {
  'Різдвяний сет': 3290,
}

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

/** Відбір лише сетів — для їхнього списку */
export const SET_ONLY_FILTER = SET_PRODUCTS.map(p => `deal_title.ilike."*${p}*"`).join(',')
