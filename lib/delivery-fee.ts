/**
 * Вартість доставки.
 *
 * Замовлення до тисячі гривень везуть за 50 ₴, дорожчі — безкоштовно. Поріг
 * рахується від товарів, без самої доставки: інакше замовлення на 980 ₴ з
 * доставкою перевалило б за тисячу й доставку б собі скасувало.
 *
 * У CRM це не поле зі знижкою, а звичайний рядок замовлення — той самий
 * товар «Доставка замовлення», що його додає сайт. Так доставку видно і в
 * бланку складу, і в сумі, і нічого не треба лічити двічі.
 */
import type { ManualLine } from '@/lib/manual-orders'

export const DELIVERY_TITLE = 'Доставка замовлення'
export const DELIVERY_FEE = 50
/** Понад цю суму (не включно) доставка безкоштовна */
export const FREE_DELIVERY_FROM = 1000
/** Той самий товар у каталозі Бітрікса, яким доставку проводить сайт */
export const BITRIX_DELIVERY_PRODUCT_ID = 20030

/**
 * Швидка доставка (Glovo / Uklon) — виняток із правила вище.
 *
 * Клієнт обрав її на сайті й заплатив ціну, яку бачив на оформленні, — вона
 * не залежить ні від порогу, ні від наших п'ятдесяти гривень. Сайт кладе її
 * в угоду тим самим товаром доставки, лише з назвою «Швидка доставка», і за
 * назвою ми її впізнаємо: такий рядок не перераховуємо й не прибираємо, а
 * звичайну доставку поруч не дописуємо.
 */
export const FAST_DELIVERY_TITLE = 'Швидка доставка'

export const isFastDeliveryLine = (l: { title: string }) =>
  l.title.trim().startsWith(FAST_DELIVERY_TITLE)

/** Рядок доставки — звичайної чи швидкої */
export const isDeliveryLine = (l: { title: string }) =>
  l.title.trim() === DELIVERY_TITLE || isFastDeliveryLine(l)

/** Чи є в переліку позицій (рядки «назва, к-сть x ціна») швидка доставка */
export const hasFastDelivery = (items: string | null | undefined) =>
  !!items && items.split('\n').some(l => isFastDeliveryLine({ title: l }))

/**
 * Чиєї доставки стосується це правило.
 *
 * Нашої — тієї, що возить наш кур'єр за нашим графіком: сайт і телефон.
 * Маркетплейсне замовлення везе майданчик, його умови доставки домовлені
 * з покупцем там, і ціна вже порахована в чеку, який покупець бачив.
 * Дописати туди свої п'ятдесят гривень означає виставити рахунок за те,
 * про що з людиною ніхто не говорив, — а поріг у тисячу там не значить
 * нічого, бо рахує майданчик по-своєму.
 */
export const chargesOwnDelivery = (platform: string | null | undefined) =>
  platform === 'site' || platform === 'manual'

/** Сума товарів без доставки. */
export function goodsTotal(lines: ManualLine[]): number {
  const sum = lines
    .filter(l => !isDeliveryLine(l))
    .reduce((s, l) => s + l.qty * l.price_per_unit, 0)
  return Math.round(sum * 100) / 100
}

export const deliveryFeeFor = (lines: ManualLine[]): number =>
  goodsTotal(lines) > FREE_DELIVERY_FROM ? 0 : DELIVERY_FEE

/**
 * Додає рядок доставки, якщо він належиться.
 *
 * Якщо рядок уже є — не дублюємо, а перераховуємо: оператор міг дозамовити
 * товарів і перетнути поріг, поки складав замовлення.
 */
export function withDelivery(lines: ManualLine[]): ManualLine[] {
  const goods = lines.filter(l => !isDeliveryLine(l))
  // Швидку доставку клієнт уже оплатив за своєю ціною — лишаємо як є
  const fast = lines.find(isFastDeliveryLine)
  if (fast) return [...goods, fast]
  const fee = deliveryFeeFor(goods)
  if (!fee) return goods

  return [...goods, {
    product_id: null,
    title: DELIVERY_TITLE,
    unit: 'шт',
    // Доставка нічого не важить — у вагу замовлення вона не йде
    unit_weight: 0,
    price_per_unit: fee,
    qty: 1,
  }]
}
