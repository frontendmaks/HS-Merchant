export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getCurrentRole, canAccess } from '@/lib/getRole'
import { createServiceClient } from '@/lib/supabase/service'
import { marketplaceBalances, BALANCE_THRESHOLDS, LOW_BALANCE_UAH, type MarketplaceBalance } from '@/lib/marketplace-balance'
import ManualBalance from './ManualBalance'

/**
 * Баланси майданчиків.
 *
 * Одне питання: де вже пора поповнювати. Тому головне на картці — сама
 * сума й скільки днів лишилось до блокування, а розклад по статтях
 * нижче й дрібним.
 */

const money = (n: number) =>
  n.toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₴'

/**
 * Колір беремо від доступного, а не від балансу: гроші, утримані під
 * замовлення в дорозі, на рахунку ще лежать, але вони вже чужі.
 */
function tone(b: MarketplaceBalance): { border: string; text: string } {
  const value = b.available ?? b.amount
  if (value == null) return { border: 'border-zinc-800', text: 'text-zinc-400' }
  if (value <= 0) return { border: 'border-red-900', text: 'text-red-400' }
  if (value < LOW_BALANCE_UAH) return { border: 'border-amber-900', text: 'text-amber-400' }
  return { border: 'border-emerald-900', text: 'text-emerald-400' }
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' })

export default async function BalancesPage() {
  const role = await getCurrentRole()
  if (!canAccess('balances', role)) redirect('/orders')

  const cards = await marketplaceBalances(createServiceClient())
  const now = new Date().toLocaleString('uk-UA', {
    timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  })

  return (
    <div className="p-4 lg:p-8 max-w-5xl">
      <div className="mb-6">
        <h1 className="text-xl lg:text-2xl font-semibold text-white">Баланси майданчиків</h1>
        <p className="text-zinc-500 text-sm mt-1">
          Скільки грошей лишилось на рахунку кожного маркетплейсу. Станом на {now}.
          Rozetka відповідає сама; Prom і MauDau балансу через API не віддають, тож
          їхню цифру вносять із кабінету — виправити можна кожну.
          Комісія замовлення утримується, доки воно в дорозі: доставлене —
          списується остаточно, скасоване чи повернене — вертається на баланс.
          Коли доступного лишиться менше за {BALANCE_THRESHOLDS[0]} ₴, а потім
          менше за {BALANCE_THRESHOLDS[1]} ₴, прийде сповіщення в дзвіночок.
        </p>
      </div>

      <div className="space-y-3">
        {cards.map(b => {
          const t = tone(b)
          return (
            <div key={b.platform} className={`rounded-xl border bg-zinc-900 p-5 ${t.border}`}>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-white font-medium">{b.label}</div>

                  {b.amount != null ? (
                    <div className={`mt-1 text-2xl font-semibold tabular-nums ${t.text}`}>
                      {money(b.amount)}
                    </div>
                  ) : (
                    <div className="mt-1 text-zinc-500 text-sm">Баланс недоступний</div>
                  )}

                  {/* Резерв: комісія замовлень, які ще в дорозі. Гроші на
                      рахунку лежать, але розпоряджатися ними вже не можна. */}
                  {b.ledger && b.ledger.reserved > 0 && b.available != null && (
                    <div className="mt-1 text-sm">
                      <span className="text-zinc-400">Утримано під {b.ledger.reservedOrders} замовл.: </span>
                      <span className="text-zinc-300 tabular-nums">{money(b.ledger.reserved)}</span>
                      <span className="text-zinc-400"> — доступно </span>
                      <span className={`tabular-nums font-medium ${t.text}`}>{money(b.available)}</span>
                    </div>
                  )}

                  {/* Що сталося з цифрою, відколи її внесли: списане
                      відняли самі, бо кабінет цього ще не показував. */}
                  {b.source === 'manual' && b.base != null && b.ledger && (b.ledger.charged > 0 || b.ledger.released > 0) && (
                    <div className="mt-1 text-sm text-zinc-400">
                      Внесено {money(b.base)}
                      {b.notedAt && ` ${day(b.notedAt)}`}
                      {b.ledger.charged > 0 && <>; списано {money(b.ledger.charged)} за {b.ledger.chargedOrders} доставлених</>}
                      {b.ledger.released > 0 && <>; повернулось {money(b.ledger.released)} за {b.ledger.releasedOrders} скасованих</>}
                    </div>
                  )}

                  {/* У живої цифри списане вже враховане — тут воно лише
                      для ока, віднімати його вдруге не можна. */}
                  {b.source === 'api' && b.ledger && b.ledger.charged > 0 && (
                    <div className="mt-1 text-xs text-zinc-600">
                      Списано за доставлені з {day(b.ledger.since)}: {money(b.ledger.charged)}
                      {' '}({b.ledger.chargedOrders} замовл.) — уже враховано в балансі
                    </div>
                  )}

                  {b.daysToLock != null && (
                    <div className="mt-1 text-sm text-amber-400">
                      До блокування магазину {b.daysToLock} дн.
                    </div>
                  )}

                  {/* Сума сама по собі не каже, коли поповняти: 660 ₴ — це
                      багато чи мало, залежить від того, як швидко списують.
                      Темп беремо з історії операцій самого майданчика. */}
                  {b.burn && b.burn.spent > 0 && (
                    <div className="mt-2 text-sm text-zinc-400">
                      Списано за {b.burn.days} дн.: {money(b.burn.spent)} —
                      {' '}у середньому {money(b.burn.perDay)}/день.
                      {b.burn.daysLeft != null && (
                        <> За цим темпом вистачить ще приблизно на{' '}
                          <span className="text-zinc-200">{b.burn.daysLeft} дн.</span>
                          {b.burn.until && ` (до ${new Date(b.burn.until).toLocaleDateString('uk-UA', {
                            day: 'numeric', month: 'long', year: 'numeric' })})`}
                        </>
                      )}
                    </div>
                  )}

                  {b.burn?.last && (
                    <div className="mt-1 text-xs text-zinc-600">
                      Остання операція: {b.burn.last.title}, {money(b.burn.last.amount)} —
                      {' '}{new Date(b.burn.last.date.replace(' ', 'T')).toLocaleDateString('uk-UA', {
                        day: 'numeric', month: 'long', year: 'numeric' })}
                    </div>
                  )}

                  {b.available != null && b.available < LOW_BALANCE_UAH && (
                    <div className="mt-1 text-sm text-zinc-400">
                      Менше за {LOW_BALANCE_UAH} ₴ — варто поповнити.
                    </div>
                  )}

                  {b.note && <p className="mt-2 text-sm text-zinc-500 max-w-prose">{b.note}</p>}

                  {b.source === 'manual' && b.notedAt && (
                    <div className="mt-1 text-xs text-zinc-600">
                      Цифра з кабінету, не жива: майданчик її не віддає.
                    </div>
                  )}

                  <ManualBalance
                    platform={b.platform}
                    amount={b.base ?? b.amount}
                    notedAt={b.notedAt}
                    readOnly={role === 'viewer'}
                    live={b.source === 'api'}
                  />

                  {b.error && (
                    <p className="mt-2 text-sm text-red-400 max-w-prose">
                      Не вдалося спитати: {b.error}
                    </p>
                  )}
                </div>

                <div className="shrink-0 flex items-center gap-2">
                  <Link
                    href={`/balances/${b.platform}`}
                    className="px-3 py-2 rounded-lg text-sm bg-zinc-800 text-zinc-300
                               hover:text-white hover:bg-zinc-700 transition-colors"
                  >
                    Журнал
                  </Link>
                  <a
                    href={b.cabinetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-2 rounded-lg text-sm bg-zinc-800 text-zinc-300
                               hover:text-white hover:bg-zinc-700 transition-colors"
                  >
                    Кабінет ↗
                  </a>
                </div>
              </div>

              {b.parts.length > 0 && (
                <div className="mt-4 pt-3 border-t border-zinc-800 grid gap-x-6 gap-y-1
                                grid-cols-[auto_1fr] sm:grid-cols-[auto_1fr_auto_1fr]">
                  {b.parts.map(p => (
                    <div key={p.label} className="contents">
                      <div className="text-sm text-zinc-500">{p.label}</div>
                      <div className="text-sm text-zinc-300 tabular-nums">{money(p.amount)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
