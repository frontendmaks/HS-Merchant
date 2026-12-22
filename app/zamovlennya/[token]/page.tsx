export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'
import { marketNumberLabel } from '@/lib/order-source'
import { createServiceClient } from '@/lib/supabase/service'
import { setProductOf } from '@/lib/order-sets'
import PrintButton from './PrintButton'

/**
 * Бланк замовлення для складу.
 *
 * Відкривається за токеном, без входу в Мерчант: комірник не має акаунта, але
 * має отримати замовлення. Сторінка свідомо проста — її друкують або читають
 * із телефона, тож нічого, крім самого замовлення, на ній немає.
 */
const INK = '#09090b'
const GREY = '#a1a1aa'
const THICK = `2px solid ${INK}`
const THIN = '1px solid #d4d4d8'

/** Темне тло довкола аркуша — щоб бланк читався як аркуш, а не як сторінка */
const SURROUND: React.CSSProperties = {
  minHeight: '100vh',
  background: '#18181b',
  // На телефоні поля довкола аркуша з'їдають ширину, якої і так бракує
  padding: '12px 8px',
}

const SHEET: React.CSSProperties = {
  background: '#ffffff',
  color: INK,
  maxWidth: '48rem',
  margin: '0 auto',
  /*
   * Бланк читають із телефона — стоячи біля ваг, однією рукою.
   *
   * Поля в 28 пікселів з кожного боку на екрані 375 лишали таблиці
   * товарів менше трьохсот, і назви переносились по складах. На друк це
   * не впливає: там свої поля, і їх задає принтер.
   */
  padding: 'clamp(14px, 4vw, 32px)',
  borderRadius: 6,
  boxShadow: '0 10px 40px rgba(0,0,0,.45)',
}

const MUTED: React.CSSProperties = { color: '#52525b' }

/*
 * Номер має бути зручно натиснути пальцем.
 *
 * Сам рядок тексту заввишки вісімнадцять пікселів — це смужка, у яку
 * великим пальцем не влучити з першого разу, а дзвонять із бланка
 * стоячи біля ваг. Доважуємо його до сорока чотирьох — звичної міри
 * дотику, — але тільки на екрані: на папері це просто текст.
 */
const SCREEN_CSS = `@media screen {
  .tel-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 2px 0;
    text-decoration: underline;
  }
}`

const PRINT_CSS = `@media print {
  .sheet-surround { background: #fff !important; padding: 0 !important; min-height: 0 !important }
  .sheet { box-shadow: none !important; padding: 0 !important; max-width: none !important;
           border-radius: 0 !important }
}`

export default async function OrderSheet({
  params,
  /**
   * Той самий аркуш у двох прочитаннях.
   *
   * Складу потрібні номер ящика, склад і кнопка друку. Клієнтові —
   * нічого з цього: номер ящика йому ні про що не каже, склад тим паче,
   * а друкувати він не буде. Лишається те саме замовлення, тільки без
   * нашої внутрішньої кухні.
   */
  forCustomer = false,
}: {
  params: Promise<{ token: string }>
  forCustomer?: boolean
}) {
  const { token } = await params
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) notFound()

  const service = createServiceClient()
  const { data: order } = await service
    .from('orders')
    .select(`id, external_id, manual_number, market_number, platform, delivery_date, delivery_slot,
             warehouse, customer_name, customer_phone, address,
             total, weight, operator_comment, customer_comment, status, created_at`)
    .eq('share_token', token)
    .maybeSingle()

  if (!order) notFound()

  const { data: items } = await service
    .from('order_items')
    .select('position, title, unit, ordered_qty, ordered_pieces, order_unit, price_per_unit, ordered_total, product_id')
    .eq('order_id', order.id)
    .order('position')

  /*
   * Код 1С — для сету, і тільки для складу.
   *
   * Решту позицій комірник бере з полиці за назвою, а сет пробивають
   * окремою номенклатурою: без коду його в 1С шукають назвою, якої
   * там чотири різні. Клієнтові цей рядок ні про що не каже, тож у
   * його примірнику бланка його немає.
   */
  const setLines = forCustomer
    ? []
    : (items ?? []).filter(i => setProductOf(i.title as string) && i.product_id)
  const { data: setCards } = setLines.length
    ? await service.from('products').select('id, code_1c')
      .in('id', setLines.map(i => i.product_id as string))
    : { data: [] as { id: string; code_1c: string | null }[] }
  const codeOf = new Map(
    (setCards ?? []).map(p => [p.id as string, p.code_1c as string | null]))

  const when = order.delivery_date
    ? new Date(order.delivery_date as string).toLocaleDateString('uk-UA', {
        day: '2-digit', month: '2-digit', year: 'numeric' })
    : '—'

  return (
    /**
     * Бланк не слухається теми Мерчанта.
     *
     * У світлій темі палітра перевертається — `--color-white` стає майже
     * чорним, — і аркуш, який мав бути білим, ставав чорним з чорним текстом.
     * Тут це не косметика: бланк друкують, і він має виглядати як аркуш
     * незалежно від того, кому й у якій темі відкрився. Тому кольори задані
     * числами, а не класами, які тема може перевизначити.
     */
    <div style={SURROUND} className="sheet-surround">
      {/* Друк іде на папір: тло й тінь там зайві, а кольори класами задати
          не можна — тема їх перевизначає */}
      <style>{SCREEN_CSS}</style>
        <style>{PRINT_CSS}</style>
      <div style={SHEET} className="sheet">
        <div style={{ borderBottom: THICK }} className="flex items-start justify-between gap-4 pb-3">
          <div>
            <h1 className="text-2xl font-bold">
              {forCustomer
                ? 'Ваше замовлення'
                /* Маркетплейсне має власний номер — «M12»; кур'єрське —
                   номер ящика з журналу. Дві різні черги, і бланк має
                   показувати ту, за якою це замовлення шукатимуть */
                : `Замовлення № ${marketNumberLabel(order.platform, order.market_number)
                    ?? order.manual_number ?? order.external_id}`}
            </h1>
            <div className="text-sm mt-1">
              Доставка: <strong>{when}</strong>, {order.delivery_slot ?? '—'}
            </div>
          </div>
          {!forCustomer && (
            <div className="text-right text-sm">
              <div className="font-semibold">{order.warehouse ?? 'Склад не визначено'}</div>
              <div style={MUTED}>{order.external_id}</div>
            </div>
          )}
          {forCustomer && (
            <div className="text-right text-sm font-semibold">Галицька Свіжина</div>
          )}
        </div>

        <table className="w-full text-sm mt-4">
          <tbody>
            <tr><td className="py-1 pr-4 font-semibold w-28">ПІБ</td><td>{order.customer_name}</td></tr>
            <tr>
              <td className="py-1 pr-4 font-semibold">Контакти</td>
              <td>
                {/* Дотик набирає номер: комірник і кур'єр дзвонять із того
                    самого екрана, на якому читають бланк */}
                <a href={`tel:${(order.customer_phone ?? '').replace(/[^\d+]/g, '')}`}
                  className="tel-link"
                  style={{ color: INK }}>
                  {order.customer_phone}
                </a>
              </td>
            </tr>
            <tr><td className="py-1 pr-4 font-semibold align-top">Адреса</td><td>{order.address}</td></tr>
          </tbody>
        </table>

        <h2 className="text-lg font-bold mt-6 mb-2">Перелік товару</h2>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr style={{ borderTop: THICK, borderBottom: THICK }}>
              <th className="text-left py-1.5 w-8">№</th>
              <th className="text-left py-1.5">Назва</th>
              <th className="text-right py-1.5 w-24">Кількість</th>
              <th className="text-right py-1.5 w-24">Ціна</th>
              <th className="text-right py-1.5 w-24">Сума</th>
            </tr>
          </thead>
          <tbody>
            {(items ?? []).map((i, n) => (
              <tr key={i.position as number} style={{ borderBottom: THIN }}>
                <td className="py-2">{n + 1}</td>
                <td className="py-2">
                  {i.title}
                  {codeOf.get(i.product_id as string) && (
                    <span className="block text-xs" style={MUTED}>
                      код 1С: {codeOf.get(i.product_id as string)}
                    </span>
                  )}
                </td>
                <td className="py-2 text-right whitespace-nowrap">
                  {i.order_unit === 'шт' && i.ordered_pieces ? (
                    <>
                      <strong>{Number(i.ordered_pieces)} шт</strong>
                      <span style={MUTED}> ≈ {Number(i.ordered_qty)} кг</span>
                    </>
                  ) : (
                    <>{Number(i.ordered_qty)} {i.unit}</>
                  )}
                </td>
                <td className="py-2 text-right whitespace-nowrap">
                  {Number(i.price_per_unit)} ₴
                </td>
                <td className="py-2 text-right whitespace-nowrap">
                  {Number(i.ordered_total ?? 0)} ₴
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr style={{ borderTop: THICK }} className="font-bold">
              <td colSpan={4} className="py-2 text-right">Разом</td>
              <td className="py-2 text-right whitespace-nowrap">
                {/* Сума своїх же рядків, а не поле замовлення: підсумок під
                    стовпчиком мусить дорівнювати стовпчику, хоч би що
                    сталося з полем */}
                {Math.round((items ?? []).reduce(
                  (sum: number, i) => sum + Number(i.ordered_total ?? 0), 0) * 100) / 100} ₴
              </td>
            </tr>
            {order.weight != null && (
              <tr>
                <td colSpan={4} className="py-1 text-right" style={MUTED}>Орієнтовна вага</td>
                <td className="py-1 text-right whitespace-nowrap" style={MUTED}>
                  {Number(order.weight)} кг
                </td>
              </tr>
            )}
          </tfoot>
        </table>

        {/*
          * Коментар покупця — і для комірника, і для клієнта.
          *
          * Його пише сама людина, замовляючи: «подзвоніть перед
          * приїздом», «без цибулі», «домофон не працює». Доти він жив
          * лише в замовленні, а на бланк не потрапляв — і те, про що
          * просили, читав хіба що оператор.
          */}
        {/*
          * Заголовок — вивернутий, текст — великий.
          *
          * Бланк читають не за столом: його друкують і кладуть на ящик,
          * або дивляться з телефона в цеху. Тонка сіра рамка там
          * зливалася з таблицею позицій, і прохання «подзвоніть перед
          * приїздом» помічали вже після того, як не подзвонили.
          *
          * Чорна смуга із білим написом видно боковим зором і на папері,
          * і на екрані — а друк її не губить, бо це суцільна заливка, а
          * не відтінок.
          */}
        {order.customer_comment && (
          <div className="mt-5 text-sm print:mt-4" style={{ border: `3px solid ${INK}` }}>
            <div className="px-3 py-1.5 font-bold tracking-wide uppercase text-xs"
              style={{ background: INK, color: '#fff', printColorAdjust: 'exact',
                       WebkitPrintColorAdjust: 'exact' }}>
              Коментар клієнта
            </div>
            <div className="px-3 py-2.5 whitespace-pre-wrap font-semibold text-base leading-snug">
              {order.customer_comment}
            </div>
          </div>
        )}

        {/*
          * Коментар оператора — так само помітний, але інший на вигляд.
          *
          * Дві однакові рамки поруч зливаються в одну думку, і комірник
          * читає чуже прохання як клієнтове. Тут заливка сіра, а не
          * чорна: видно одразу, що це інша тема, ще до того, як прочитав
          * заголовок.
          */}
        {!forCustomer && order.operator_comment && (
          <div className="mt-3 text-sm" style={{ border: `3px solid ${INK}` }}>
            <div className="px-3 py-1.5 font-bold tracking-wide uppercase text-xs"
              style={{ background: GREY, color: INK, printColorAdjust: 'exact',
                       WebkitPrintColorAdjust: 'exact' }}>
              Коментар оператора
            </div>
            <div className="px-3 py-2.5 whitespace-pre-wrap font-semibold text-base leading-snug">
              {order.operator_comment}
            </div>
          </div>
        )}

        {!forCustomer && <PrintButton />}
      </div>
    </div>
  )
}
