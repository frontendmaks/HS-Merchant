/**
 * Журнал балансу по одному майданчику.
 *
 * Три різні речі в одному стрічці подій, бо саме так їх і читають:
 * що утримали під замовлення, що списали після доставки, що повернулось
 * після скасування — і коли людина вносила цифру з кабінету.
 *
 * Для Rozetka поруч лягає і її власний журнал операцій: роялті, реклама,
 * логістика. Нашого реєстру там немає й бути не може — він рахує комісію
 * замовлень, а майданчик списує ще й за те, що до замовлень не має
 * стосунку.
 */
import { rozetkaGet } from '@/lib/rozetka-api'
import type { BalancePlatform } from '@/lib/marketplace-balance'
import type { createServiceClient } from '@/lib/supabase/service'

type Service = ReturnType<typeof createServiceClient>

export type JournalKind = 'hold' | 'charge' | 'release' | 'note'

export interface JournalOrder {
  id: string
  number: string
  customer: string | null
  total: number | null
  stage: string | null
  status: string | null
  date: string | null
}

export interface JournalEntry {
  kind: JournalKind
  at: string
  /** Сума зі знаком: мінус — гроші пішли, плюс — повернулись */
  amount: number
  order: JournalOrder | null
  /** Хто вніс цифру — лише для рядків журналу, які писала людина */
  by: string | null
}

/** Операція самого майданчика — те, що він списав поза замовленнями */
export interface PlatformOperation {
  at: string
  title: string
  amount: number
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : 0
  return Number.isFinite(n) ? n : 0
}

interface LedgerRow {
  order_id: string
  kind: JournalKind
  amount: number | string
  held_at: string
  settled_at: string | null
  orders: {
    external_id: string | null
    market_number: number | null
    customer_name: string | null
    total: number | string | null
    stage: string | null
    status: string | null
    order_date: string | null
  } | null
}

/**
 * Знак суми.
 *
 * Утримання й списання віднімають, повернення додає. Без знаку журнал
 * перетворюється на стовпчик чисел, у якому не видно, куди поїхали гроші.
 */
const signed = (kind: JournalKind, amount: number) =>
  kind === 'release' ? Math.abs(amount) : -Math.abs(amount)

export async function balanceJournal(
  service: Service,
  platform: BalancePlatform,
  limit = 200,
): Promise<JournalEntry[]> {
  const [{ data: ledger }, { data: notes }] = await Promise.all([
    service
      .from('balance_ledger')
      .select('order_id, kind, amount, held_at, settled_at, '
        + 'orders(external_id, market_number, customer_name, total, stage, status, order_date)')
      .eq('platform', platform)
      .order('settled_at', { ascending: false, nullsFirst: true })
      .limit(limit),
    service
      .from('balance_notes')
      .select('amount, noted_at, profiles:noted_by(full_name, email)')
      .eq('platform', platform)
      .order('noted_at', { ascending: false })
      .limit(50),
  ])

  const fromLedger: JournalEntry[] = ((ledger ?? []) as unknown as LedgerRow[]).map(r => {
    const o = r.orders
    return {
      kind: r.kind,
      at: r.settled_at ?? r.held_at,
      amount: signed(r.kind, num(r.amount)),
      order: o ? {
        id: r.order_id,
        number: o.external_id || (o.market_number != null ? `#${o.market_number}` : '—'),
        customer: o.customer_name,
        total: o.total != null ? num(o.total) : null,
        stage: o.stage,
        status: o.status,
        date: o.order_date,
      } : null,
      by: null,
    }
  })

  interface NoteRow {
    amount: number | string
    noted_at: string
    profiles: { full_name: string | null; email: string | null } | null
  }

  const fromNotes: JournalEntry[] = ((notes ?? []) as unknown as NoteRow[]).map(n => ({
    kind: 'note' as const,
    at: n.noted_at,
    amount: num(n.amount),
    order: null,
    by: n.profiles?.full_name || n.profiles?.email || null,
  }))

  return [...fromLedger, ...fromNotes]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, limit)
}

interface ConsolidatedOperation {
  operation_type_title: string
  debit: number | string
  credit: number | string
  transaction_ts: string
}

/**
 * Журнал операцій самої Rozetka.
 *
 * Єдиний майданчик, який його віддає. Якщо запит не вдався — порожньо, а
 * не помилка: наш власний журнал від цього не стає гіршим.
 */
export async function platformOperations(platform: BalancePlatform): Promise<PlatformOperation[]> {
  if (platform !== 'rozetka') return []
  try {
    const content = await rozetkaGet<{ consolidatedBalances?: ConsolidatedOperation[] }>(
      '/balance-consolidated/search?page=1&per_page=100')
    return (content?.consolidatedBalances ?? []).map(o => ({
      at: o.transaction_ts,
      title: o.operation_type_title,
      amount: num(o.debit) || num(o.credit),
    }))
  } catch {
    return []
  }
}
