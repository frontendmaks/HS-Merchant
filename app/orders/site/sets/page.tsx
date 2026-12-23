export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { getCurrentRole, canAccess } from '@/lib/getRole'
import { dealUrl } from '@/lib/bitrix-portal'
import { SITE_PLATFORMS } from '@/lib/order-source'
import { SET_LISTS, SET_PRICE, setAmount, setAwaitingCall, setFilter, setPieces, setProductOf, type CallStatus } from '@/lib/order-sets'
import OperatorNote from '../../OperatorNote'
import CallActions from './CallActions'
import SetPieces from './SetPieces'

/**
 * Заявки на сети з сайту — список для обдзвону.
 *
 * Сет замовляють наперед, і форма сайту дня не питає: про нього
 * домовляється оператор. Тому тут немає ні дня, ні складу, ні бланка —
 * лише хто, куди, скільки й чим скінчився дзвінок. Підтверджений сет
 * переходить у загальну чергу свого дня, але тут лишається видно, що з
 * ним говорили.
 */

interface Row {
  id: string; external_id: string | null; bitrix_deal_id: number | null
  deal_title: string | null; customer_name: string | null; customer_phone: string | null
  address: string | null; total: number | null; status: string | null
  warehouse: string | null; delivery_slot: string | null
  customer_comment: string | null; operator_comment: string | null; set_pieces: number | null
  call_status: CallStatus | null; called_at: string | null; called_by: string | null
  delivery_date: string | null; created_at: string; manual_number: number | null
}

const TABS: { key: string; label: string; match: (o: Row) => boolean }[] = [
  {
    key: 'todo', label: 'Обдзвонити',
    match: o => (!o.call_status || o.call_status === 'no_answer')
      && o.status !== 'Скасовано' && setAwaitingCall(o),
  },
  { key: 'confirmed', label: 'Підтверджені', match: o => o.call_status === 'confirmed' },
  {
    key: 'declined', label: 'Відмови / скасовані',
    match: o => o.call_status === 'declined' || o.status === 'Скасовано',
  },
  { key: 'all', label: 'Усі', match: () => true },
]

const money = (n: number | null) =>
  (n ?? 0).toLocaleString('uk-UA', { maximumFractionDigits: 0 }) + ' ₴'

const when = (iso: string | null) => iso
  ? new Date(iso).toLocaleString('uk-UA', {
      timeZone: 'Europe/Kyiv', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    })
  : '—'

const shortDay = (d: string | null) => d
  ? new Date(`${d}T12:00:00`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' })
  : '—'

/** Телефон у вигляді, який можна набрати одним дотиком */
function telHref(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  return digits ? `tel:+${digits.startsWith('380') ? digits : `38${digits}`}` : null
}

function prettyPhone(phone: string | null): string {
  const d = (phone ?? '').replace(/\D/g, '')
  const m = d.match(/^380(\d{2})(\d{3})(\d{2})(\d{2})$/)
  return m ? `+38 (0${m[1]}) ${m[2]} ${m[3]} ${m[4]}` : (phone ?? '—')
}

export default async function SetsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; set?: string }>
}) {
  const role = await getCurrentRole()
  if (!canAccess('orders', role)) redirect('/')
  const readOnly = role === 'viewer'
  const { tab = 'todo', set } = await searchParams
  const list = SET_LISTS.find(l => l.key === set) ?? SET_LISTS[0]

  const service = createServiceClient()
  /* Склади на вибір — ті самі, що й у правці замовлення: з карти зон */
  const { data: zones } = await service.from('delivery_zones').select('warehouse')
  const warehouses = [...new Set((zones ?? []).map(z => z.warehouse as string))].sort()
  const COLS = 'id, external_id, bitrix_deal_id, deal_title, customer_name, customer_phone, address, total, status, warehouse, delivery_slot, customer_comment, operator_comment, set_pieces, call_status, called_at, called_by, delivery_date, created_at, manual_number'
  const lists = await Promise.all(SET_LISTS.map(async l => {
    const { data } = await service.from('orders')
      .select(COLS)
      .in('platform', [...SITE_PLATFORMS])
      .or(setFilter(l.product))
      .order('created_at', { ascending: false })
      .limit(1000)
    return (data ?? []) as Row[]
  }))
  /* Угоду з назвою обох сетів показуємо лише там, де сет названо першим */
  const own = (l: (typeof SET_LISTS)[number], rows: Row[]) =>
    rows.filter(o => setProductOf(o.deal_title) === l.product)
  const all = own(list, lists[SET_LISTS.indexOf(list)])
  const todoOf = (rows: Row[]) => rows.filter(TABS[0].match).length

  const current = TABS.find(t => t.key === tab) ?? TABS[0]
  const rows = all.filter(current.match)
  /*
   * Найраніший день, про який можна домовитись, — сьогоднішній.
   *
   * Доти календар починався з завтра: сет вважався замовленням
   * наперед, і сьогоднішнє число було в ньому сірим. Та 23 грудня
   * клієнтка попросила сет на той самий день, і оператор не мав чим
   * це записати. Склад устигає, поки відчинений, а чи встигає — знає
   * той, хто говорить із клієнтом, не календар.
   */
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })

  const live = all.filter(o => o.status !== 'Скасовано' && o.call_status !== 'declined')

  return (
    <div className="bg-zinc-950 text-white space-y-4">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">Сети з сайту</h1>
        <p className="text-zinc-400 text-sm mt-0.5">
          Заявки на {list.product}. Подзвоніть клієнту, домовтеся про день, період і склад —
          і після підтвердження сет піде в загальну чергу цього дня, як звичайне замовлення.
        </p>
      </div>

      <div className="flex gap-3 text-sm">
        <Link href="/orders/site" className="text-zinc-400 hover:text-white">← Замовлення (Сайт)</Link>
      </div>

      <div className="flex flex-wrap gap-2">
        {SET_LISTS.map((l, i) => {
          const active = l.key === list.key
          const todo = todoOf(own(l, lists[i]))
          return (
            <Link key={l.key} href={`?set=${l.key}`}
              className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${active
                ? (l.key === 'novyi-rik' ? 'bg-sky-700 text-white' : 'bg-red-700 text-white')
                : 'bg-zinc-900 text-zinc-300 hover:text-white border border-zinc-800'}`}>
              {l.key === 'novyi-rik' ? '✨ ' : '🎄 '}{l.product}
              {todo > 0 && <span className="ml-2 px-1.5 rounded bg-white/20 tabular-nums">{todo}</span>}
            </Link>
          )
        })}
      </div>

      <div className="bg-zinc-900 rounded-xl border border-zinc-800 px-4 py-3 flex flex-wrap gap-x-8 gap-y-2">
        {[
          ['Заявок', live.length],
          ['Сетів', live.reduce((s, o) => s + setPieces(o), 0)],
          ['Обдзвонити', all.filter(TABS[0].match).length],
          ['Підтверджено', all.filter(TABS[1].match).length],
          ['Сума', money(live.reduce((s, o) => s + setAmount(o), 0))],
        ].map(([label, value]) => (
          <div key={String(label)}>
            <div className="text-zinc-500 text-xs">{label}</div>
            <div className="text-white text-lg font-semibold tabular-nums">{value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {TABS.map(t => {
          const count = all.filter(t.match).length
          const active = t.key === current.key
          return (
            <Link key={t.key} href={`?set=${list.key}&tab=${t.key}`}
              className={`px-3 py-1.5 rounded-lg text-sm transition-colors ${active
                ? 'bg-red-600 text-white' : 'bg-zinc-900 text-zinc-400 hover:text-white border border-zinc-800'}`}>
              {t.label} <span className="tabular-nums opacity-70">{count}</span>
            </Link>
          )
        })}
      </div>

      <div className="bg-zinc-900 rounded-xl border border-zinc-800 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-zinc-500 text-xs">
              <th className="text-left px-3 py-2 whitespace-nowrap">Надійшло</th>
              <th className="text-left px-3 py-2 whitespace-nowrap">Клієнт</th>
              <th className="text-left px-3 py-2 whitespace-nowrap">Телефон</th>
              <th className="text-left px-3 py-2">Адреса</th>
              <th className="text-right px-3 py-2 whitespace-nowrap">Сетів / сума</th>
              <th className="text-left px-3 py-2">Коментар клієнта</th>
              <th className="text-left px-3 py-2 whitespace-nowrap">Дзвінок</th>
              <th className="text-left px-3 py-2 whitespace-nowrap">Нотатка оператора</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="text-center py-12 text-zinc-500">Тут порожньо</td>
              </tr>
            ) : rows.map(o => {
              const tel = telHref(o.customer_phone)
              return (
                <tr key={o.id} className="border-b border-zinc-800/60 last:border-0 align-top">
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className="text-white">{when(o.created_at)}</span>
                    {o.bitrix_deal_id && (
                      <a href={dealUrl(o.bitrix_deal_id) ?? '#'} target="_blank" rel="noreferrer"
                        className="block text-zinc-500 hover:text-zinc-300 text-xs">
                        угода #{o.bitrix_deal_id} ↗
                      </a>
                    )}
                  </td>
                  <td className="px-3 py-2 text-white">{o.customer_name || '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {tel
                      ? <a href={tel} className="text-red-400 hover:text-red-300 font-semibold">☎ {prettyPhone(o.customer_phone)}</a>
                      : <span className="text-amber-500">немає телефону</span>}
                  </td>
                  <td className="px-3 py-2 text-zinc-300 min-w-[180px]">{o.address || '—'}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                    <SetPieces id={o.id} pieces={setPieces(o)} amount={setAmount(o)}
                      price={SET_PRICE[list.product]} edited={o.set_pieces != null}
                      readOnly={readOnly} />
                  </td>
                  <td className="px-3 py-2 text-zinc-400 text-xs min-w-[160px] whitespace-pre-wrap">
                    {o.customer_comment || '—'}
                  </td>
                  <td className="px-3 py-2">
                    <CallActions id={o.id} status={o.call_status} readOnly={readOnly}
                      minDate={today} address={o.address} warehouse={o.warehouse}
                      warehouses={warehouses} date={o.delivery_date} slot={o.delivery_slot} />
                    {o.call_status === 'confirmed' && (
                      <span className="block text-zinc-400 text-xs mt-1">везти {shortDay(o.delivery_date)}</span>
                    )}
                    {o.called_at && (
                      <span className="block text-zinc-600 text-xs mt-1">
                        {o.called_by ? `${o.called_by}, ` : ''}{when(o.called_at)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 min-w-[180px]">
                    <OperatorNote orderId={o.id} initial={o.operator_comment} readOnly={readOnly} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
