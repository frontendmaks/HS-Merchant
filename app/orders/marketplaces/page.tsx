export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { Suspense } from 'react'
import { createServiceClient } from '@/lib/supabase/service'
import { getCurrentRole, canAccess } from '@/lib/getRole'
import { OPEN_STAGES, isStage, type Stage } from '@/lib/order-stage'
import OrdersToolbar from '../OrdersToolbar'
import MonthTabs from '../MonthTabs'
import OrderRow from '../OrderRow'
import WideScroll from '../WideScroll'
import { arrivalTime } from '@/lib/order-arrival'
import { MARKETPLACE_PLATFORMS } from '@/lib/order-source'

const UA_MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень']

function getMonthTabs(currentMonth: string) {
  const tabs: { value: string; label: string }[] = []
  const [curYear, curMonthNum] = currentMonth.split('-').map(Number)
  for (let y = 2026; y <= curYear; y++) {
    const maxM = y === curYear ? curMonthNum : 12
    for (let m = 1; m <= maxM; m++) {
      const value = `${y}-${String(m).padStart(2, '0')}`
      tabs.push({ value, label: `${UA_MONTHS[m - 1]} ${y}` })
    }
  }
  return tabs
}

function monthDateRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number)
  const from = `${month}-01`
  const lastDay = new Date(y, m, 0).getDate()
  const to = `${month}-${String(lastDay).padStart(2, '0')}`
  return { from, to }
}


/**
 * Старі посилання й закладки.
 *
 * Фільтр колись ходив за статусом майданчика — «other» означало «в процесі»,
 * «shipping» — «у доставці», решта були слова самих майданчиків. Тепер фільтр
 * ходить за стадією, але збережене посилання має й далі показувати те, що
 * показувало: інакше людина відкриє закладку й побачить порожню таблицю.
 */
const LEGACY_FILTERS: Record<string, Stage | 'open'> = {
  other: 'open',
  shipping: 'shipping',
  'Нове': 'new',
  'Доставлено': 'delivered',
  'Скасовано': 'canceled',
}

function stageFilterOf(raw: string): Stage | 'open' | '' {
  if (!raw) return ''
  if (raw === 'open' || isStage(raw)) return raw as Stage | 'open'
  return LEGACY_FILTERS[raw] ?? ''
}

function pct(part: number, total: number) {
  if (!total) return '0%'
  return (part / total * 100).toFixed(1) + '%'
}

interface SearchParams {
  platform?: string
  status?: string
  search?: string
  month?: string
  page?: string
}

export default async function MarketplaceOrdersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const sp = await searchParams
  const platform = sp.platform || ''
  const statusFilter = sp.status || ''
  const stageFilter = stageFilterOf(statusFilter)
  const search = sp.search || ''
  const page = Math.max(1, Math.min(10000, Number(sp.page) || 1))
  const perPage = 50
  const currentMonth = new Date().toISOString().slice(0, 7)
  const selectedMonth = sp.month || currentMonth

  const { from, to } = monthDateRange(selectedMonth)
  const tabs = getMonthTabs(currentMonth)

  const role = await getCurrentRole()
  const readOnly = role === 'viewer'
  const canSeeJournal = canAccess('orderJournal', role)

  const supabase = createServiceClient()

  // Сторінка маркетплейсів — лише їхні замовлення: ручні живуть у «Сайт», і
  // в тутешніх картках вони зсували б і відсотки, і комісію
  const statsQuery = () => supabase.from('orders')
    .select('platform,stage,total,commission')
    .in('platform', [...MARKETPLACE_PLATFORMS])
    .gte('order_date', from).lte('order_date', to).order('id')

  let query = supabase
    .from('orders')
    .select('id,external_id,market_number,platform,order_date,customer_name,customer_phone,address,branch,items,total,commission,status,stage,is_paid,ttn,np_status,np_status_code,cancel_reason,customer_comment,operator_comment, md_placed:raw->>created_at, rz_placed:raw->>created', { count: 'exact' })
    .in('platform', [...MARKETPLACE_PLATFORMS])
    .gte('order_date', from)
    .lte('order_date', to)
    .order('order_date', { ascending: false })
    .order('created_at', { ascending: false }).order('id')
    .range((page - 1) * perPage, page * perPage - 1)

  if (platform) query = query.eq('platform', platform)
  // Фільтр і картки рахують те саме й тим самим — стадією з бази
  if (stageFilter === 'open') query = query.in('stage', OPEN_STAGES)
  else if (stageFilter) query = query.eq('stage', stageFilter)
  if (search) {
    // Comments carry addresses and phone numbers the other fields do not, so
    // they are worth searching too
    query = query.or(
      `customer_name.ilike.%${search}%,external_id.ilike.%${search}%,` +
      `customer_phone.ilike.%${search}%,customer_comment.ilike.%${search}%,` +
      `operator_comment.ilike.%${search}%`,
    )
  }

  // Два запити, одна затримка.
  //
  // Раніше картки чекали на свій запит, і лише потім починався запит таблиці —
  // виходило дві повні подорожі до бази поспіль на кожне перемикання місяця.
  const [allOrders, { data: tableOrders, count: rowCount, error: listError }] = await Promise.all([
    fetchAllRows(statsQuery, 1000, 1), query,
  ])
  if (listError) throw listError

  const allOrders2 = allOrders || []
  // Stats cards respect the platform filter
  const orders = platform ? allOrders2.filter(o => o.platform === platform) : allOrders2
  const total = orders.length
  const at = (stage: Stage) => orders.filter(o => o.stage === stage)
  const delivered = at('delivered')
  const canceled = at('canceled')
  const returned = at('returned')
  const inProgress = orders.filter(o => OPEN_STAGES.includes(o.stage as Stage))
  const shipping = at('shipping')

  function buildStageHref(stage: Stage | 'open') {
    const params = new URLSearchParams()
    params.set('month', selectedMonth)
    if (platform) params.set('platform', platform)
    params.set('status', stage)
    return `?${params.toString()}`
  }

  function buildTabHref(month: string) {
    const params = new URLSearchParams()
    params.set('month', month)
    if (platform) params.set('platform', platform)
    if (statusFilter) params.set('status', statusFilter)
    if (search) params.set('search', search)
    return `?${params.toString()}`
  }

  // Адреси рахуємо тут: функцію через межу сервер–клієнт не передати
  const tabsWithHref = tabs.map(t => ({ ...t, href: buildTabHref(t.value) }))

  return (
    <div className="bg-zinc-950 text-white space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">Замовлення (Маркетплейси)</h1>
          <p className="text-zinc-400 text-sm mt-0.5">MauDau, Rozetka і Prom — статуси, ТТН, комплектація</p>
        </div>
      </div>

      <Suspense fallback={null}>
        <OrdersToolbar />
      </Suspense>

      <MonthTabs tabs={tabsWithHref} selected={selectedMonth} />

      {/* Analytics cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="bg-zinc-900 rounded-xl p-3 border border-zinc-800">
          <div className="text-zinc-400 text-xs font-medium uppercase tracking-wide mb-1">Всього замовлень</div>
          <div className="text-3xl font-bold text-white">{total}</div>
        </div>
        <div className="bg-zinc-900 rounded-xl p-3 border border-zinc-800">
          <div className="text-zinc-400 text-xs font-medium uppercase tracking-wide mb-1">Доставлено</div>
          <div className="text-3xl font-bold text-emerald-400">{delivered.length}</div>
          <div className="text-zinc-500 text-sm mt-0.5">{pct(delivered.length, total)}</div>
        </div>
        <div className="bg-zinc-900 rounded-xl p-3 border border-zinc-800">
          <div className="text-zinc-400 text-xs font-medium uppercase tracking-wide mb-1">Скасовано</div>
          <div className="text-3xl font-bold text-red-400">{canceled.length}</div>
          <div className="text-zinc-500 text-sm mt-0.5">{pct(canceled.length, total)}</div>
        </div>
        <div className="bg-zinc-900 rounded-xl p-3 border border-zinc-800">
          <div className="text-zinc-400 text-xs font-medium uppercase tracking-wide mb-1">В процесі</div>
          <Link href={buildStageHref('open')} className="text-3xl font-bold text-cyan-400 hover:text-cyan-300">
            {inProgress.length}
          </Link>
          {/* «У доставці» — окремий стан, а не різновид «в процесі»: там від нас
              уже нічого не залежить. Цифра веде у свій фільтр, щоб із картки
              можна було подивитись, що саме в неї входить. */}
          <div className="text-sm mt-0.5 flex flex-wrap gap-x-2">
            {shipping.length > 0 && (
              <Link href={buildStageHref('shipping')} className="text-zinc-500 hover:text-white">
                +{shipping.length} у доставці
              </Link>
            )}
            {returned.length > 0 && (
              <Link href={buildStageHref('returned')} className="text-amber-500/80 hover:text-amber-300">
                {returned.length} повернення
              </Link>
            )}
          </div>
        </div>
      </div>

      <div className="bg-zinc-900 rounded-xl border border-zinc-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-300">
            Замовлення
            {tableOrders && <span className="ml-2 text-zinc-500">({tableOrders.length})</span>}
          </h2>
        </div>
        <WideScroll>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-500 text-xs">
                <th className="text-left px-3 py-2 whitespace-nowrap">Дата</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Номер</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Коментар оператора</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Платформа</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">ПІБ</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Телефон</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Адреса</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Відділення</th>
                <th className="text-left px-3 py-2">Товари</th>
                <th className="text-right px-3 py-2 whitespace-nowrap">Сума</th>
                <th className="text-right px-3 py-2 whitespace-nowrap">Комісія</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Статус</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">ТТН</th>
                <th className="text-left px-3 py-2 whitespace-nowrap">Причина скасування</th>
              </tr>
            </thead>
            <tbody>
              {!tableOrders?.length ? (
                <tr>
                  <td colSpan={14} className="text-center py-12 text-zinc-500">
                    Немає замовлень
                  </td>
                </tr>
              ) : (
                tableOrders.map(order => (
                  <OrderRow
                    key={order.id}
                    id={order.id}
                    external_id={order.external_id}
                    market_number={order.market_number}
                    platform={order.platform}
                    order_date={order.order_date}
                    arrival={arrivalTime(order.platform, { created_at: order.md_placed, created: order.rz_placed })}
                    customer_name={order.customer_name}
                    customer_phone={order.customer_phone}
                    address={order.address}
                    branch={order.branch}
                    items={order.items}
                    total={order.total}
                    commission={order.commission}
                    status={order.status}
                    is_paid={order.is_paid}
                    ttn={order.ttn}
                    np_status={order.np_status}
                    np_status_code={order.np_status_code}
                    cancel_reason={order.cancel_reason}
                    customer_comment={order.customer_comment}
                    operator_comment={order.operator_comment}
                    readOnly={readOnly}
                    canSeeJournal={canSeeJournal}
                  />
                ))
              )}
            </tbody>
          </table>
        </WideScroll>
      </div>
      <div className="flex gap-4 items-center text-sm text-zinc-400">
        <span>{rowCount ?? 0} замовлень · сторінка {page} з {Math.max(1, Math.ceil((rowCount ?? 0) / perPage))}</span>
        {page > 1 && <Link href={`?${new URLSearchParams({ ...sp, page: String(page - 1) })}`}>← Назад</Link>}
        {page * perPage < (rowCount ?? 0) && <Link href={`?${new URLSearchParams({ ...sp, page: String(page + 1) })}`}>Далі →</Link>}
      </div>
    </div>
  )
}
