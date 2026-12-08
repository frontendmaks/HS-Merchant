export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { getCurrentRole, canAccess } from '@/lib/getRole'
import { createServiceClient } from '@/lib/supabase/service'
import { marketplaceBalances, type BalancePlatform } from '@/lib/marketplace-balance'
import { balanceJournal, platformOperations, type JournalEntry } from '@/lib/balance-journal'

/**
 * Журнал одного майданчика.
 *
 * Питання тут інше, ніж на головній сторінці балансів: не «скільки
 * лишилось», а «куди воно поділось». Тому все — стрічкою подій за часом,
 * від найсвіжішої, і кожен рядок каже, що саме сталося з грошима.
 */

const PLATFORMS: BalancePlatform[] = ['rozetka', 'prom', 'maudau']

const money = (n: number) =>
  n.toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₴'

const signedMoney = (n: number) => (n > 0 ? '+' : '') + money(n)

const when = (iso: string) =>
  new Date(iso.replace(' ', 'T')).toLocaleString('uk-UA', {
    timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  })

const KIND: Record<JournalEntry['kind'], { label: string; hint: string; tone: string }> = {
  hold: {
    label: 'Утримано',
    hint: 'замовлення в дорозі — комісія ще не списана, але вже не ваша',
    tone: 'text-amber-400',
  },
  charge: {
    label: 'Списано',
    hint: 'замовлення доставлене — комісія пішла остаточно',
    tone: 'text-red-400',
  },
  release: {
    label: 'Повернуто',
    hint: 'замовлення скасоване чи повернене — утримане повернулось на баланс',
    tone: 'text-emerald-400',
  },
  note: {
    label: 'Внесено баланс',
    hint: 'цифра, переписана з кабінету',
    tone: 'text-zinc-300',
  },
}

/** Адреса на саме це замовлення у списку маркетплейсів */
function orderHref(order: NonNullable<JournalEntry['order']>) {
  const params = new URLSearchParams({ search: order.number.replace('#', '') })
  if (order.date) params.set('month', order.date.slice(0, 7))
  return `/orders/marketplaces?${params.toString()}`
}

export default async function BalanceJournalPage({
  params,
}: {
  params: Promise<{ platform: string }>
}) {
  const role = await getCurrentRole()
  if (!canAccess('balances', role)) redirect('/orders')

  const { platform: raw } = await params
  if (!PLATFORMS.includes(raw as BalancePlatform)) notFound()
  const platform = raw as BalancePlatform

  const service = createServiceClient()
  const [cards, entries, operations] = await Promise.all([
    marketplaceBalances(service),
    balanceJournal(service, platform),
    platformOperations(platform),
  ])
  const card = cards.find(c => c.platform === platform)

  return (
    <div className="p-4 lg:p-8 max-w-5xl">
      <div className="mb-6">
        <Link href="/balances" className="text-sm text-zinc-500 hover:text-zinc-300">
          ← Баланси
        </Link>
        <h1 className="text-xl lg:text-2xl font-semibold text-white mt-2">
          {card?.label ?? platform}: журнал
        </h1>
        <p className="text-zinc-500 text-sm mt-1 max-w-prose">
          Куди пішли гроші з рахунку. Комісія замовлення спершу утримується,
          далі або списується після доставки, або вертається після скасування.
          Нижче — усе це рядками, від найсвіжішого.
        </p>

        {card && (
          <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <div>
              <div className="text-zinc-500">Баланс</div>
              <div className="text-white tabular-nums">
                {card.amount != null ? money(card.amount) : '—'}
              </div>
            </div>
            <div>
              <div className="text-zinc-500">Утримано</div>
              <div className="text-amber-400 tabular-nums">
                {money(card.ledger?.reserved ?? 0)}
                {card.ledger ? ` (${card.ledger.reservedOrders} замовл.)` : ''}
              </div>
            </div>
            <div>
              <div className="text-zinc-500">Доступно</div>
              <div className="text-white tabular-nums">
                {card.available != null ? money(card.available) : '—'}
              </div>
            </div>
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <p className="text-zinc-500 text-sm">Поки порожньо — жодного руху по цьому майданчику.</p>
      ) : (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950/50 text-zinc-500">
              <tr>
                <th className="text-left font-normal px-4 py-2">Коли</th>
                <th className="text-left font-normal px-4 py-2">Що сталося</th>
                <th className="text-left font-normal px-4 py-2">Замовлення</th>
                <th className="text-right font-normal px-4 py-2">Сума</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => {
                const k = KIND[e.kind]
                return (
                  <tr key={`${e.kind}-${e.order?.id ?? 'note'}-${e.at}-${i}`}
                      className="border-t border-zinc-800/80">
                    <td className="px-4 py-2 text-zinc-400 whitespace-nowrap">{when(e.at)}</td>
                    <td className="px-4 py-2">
                      <span className={k.tone}>{k.label}</span>
                      <span className="text-zinc-600"> — {k.hint}</span>
                      {e.by && <span className="text-zinc-600">, {e.by}</span>}
                    </td>
                    <td className="px-4 py-2">
                      {e.order ? (
                        <Link href={orderHref(e.order)} className="text-zinc-300 hover:text-white">
                          {e.order.number}
                          {e.order.customer && (
                            <span className="text-zinc-600"> · {e.order.customer}</span>
                          )}
                        </Link>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                    <td className={`px-4 py-2 text-right tabular-nums whitespace-nowrap ${k.tone}`}>
                      {e.kind === 'note' ? money(e.amount) : signedMoney(e.amount)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Журнал самого майданчика: він списує й за те, що до замовлень
          стосунку не має — роялті, рекламу, логістику. */}
      {operations.length > 0 && (
        <div className="mt-8">
          <h2 className="text-white font-medium">Операції майданчика</h2>
          <p className="text-zinc-500 text-sm mt-1 max-w-prose">
            Те, що Rozetka списала сама: роялті, реклама, логістика. Нашого
            реєстру тут немає — він рахує комісію замовлень, а це інші гроші.
          </p>
          <div className="mt-3 rounded-xl border border-zinc-800 bg-zinc-900 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-zinc-950/50 text-zinc-500">
                <tr>
                  <th className="text-left font-normal px-4 py-2">Коли</th>
                  <th className="text-left font-normal px-4 py-2">Операція</th>
                  <th className="text-right font-normal px-4 py-2">Сума</th>
                </tr>
              </thead>
              <tbody>
                {operations.map((o, i) => (
                  <tr key={`${o.at}-${i}`} className="border-t border-zinc-800/80">
                    <td className="px-4 py-2 text-zinc-400 whitespace-nowrap">{when(o.at)}</td>
                    <td className="px-4 py-2 text-zinc-300">{o.title}</td>
                    <td className={`px-4 py-2 text-right tabular-nums whitespace-nowrap ${
                      o.amount < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                      {signedMoney(o.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
