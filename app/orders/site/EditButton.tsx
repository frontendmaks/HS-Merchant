'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import EditOrder from './EditOrder'
import { useOrderViewers, type Viewer } from '@/lib/use-order-presence'

export default function EditButton({ id, warehouses, recheck, twin, me }: {
  id: string
  warehouses: string[]
  /** Замовлення з хибою — поруч стають кнопки огляду й ручного рішення */
  recheck?: boolean
  /** Огляд визнав замовлення другим примірником — рішення за людиною */
  twin?: boolean
  /** Хто дивиться список — щоб не показувати себе самому собі */
  me?: Viewer | null
}) {
  const viewers = useOrderViewers(id, me ?? null)
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [approving, setApproving] = useState(false)
  const [failed, setFailed] = useState('')

  /** Оператор вирішив, що замовлення готове: номер і комплектація одразу */
  async function approve() {
    setApproving(true)
    setFailed('')
    try {
      const r = await fetch(`/api/orders/${id}/approve`, { method: 'POST' })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setFailed(d.error || 'не вдалося'); return }
      router.refresh()
    } finally {
      setApproving(false)
    }
  }

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={() => setOpen(true)}
        className="text-zinc-400 hover:text-white text-xs transition-colors"
      >
        Правити
      </button>
      {/* Картка в когось відкрита. Не заборона — попередження: збереже
          той, хто натисне останнім, і про це краще знати до того */}
      {viewers.length > 0 && (
        <span
          className="text-amber-500 text-xs whitespace-nowrap"
          title={`Зараз правлять: ${viewers.join(', ')}. Збережеться те, що запишуть останнім`}
        >
          ● {viewers.join(', ')}
        </span>
      )}
      {recheck && (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            await fetch(`/api/orders/${id}/site`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ recheck: true }),
            })
            router.refresh()
            setBusy(false)
          }}
          className="text-amber-500 hover:text-amber-400 text-xs transition-colors
                     disabled:opacity-40 min-w-11"
          title="Перевірити заново — після виправлення"
        >
          {busy ? '…' : '↻'}
        </button>
      )}
      {recheck && (
        <button
          disabled={approving}
          onClick={() => void approve()}
          className="text-emerald-500 hover:text-emerald-400 text-xs transition-colors
                     disabled:opacity-40 whitespace-nowrap"
          title="Взяти номер із журналу й перевести на комплектацію"
        >
          {approving ? '…' : '✓ на комплектацію'}
        </button>
      )}
      {twin && (
        /* Схожі замовлення бувають і справжні: одна клієнтка замовила
           два однакові сети на дві адреси. Доки стоїть позначка дубля,
           замовлення не бере номера й не їде на дошку */
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            setFailed('')
            const r = await fetch(`/api/orders/${id}/not-duplicate`, { method: 'POST' })
            if (!r.ok) {
              const d = await r.json().catch(() => ({}))
              setFailed(d.error || 'не вдалося')
            }
            router.refresh()
            setBusy(false)
          }}
          className="text-sky-400 hover:text-sky-300 text-xs transition-colors
                     disabled:opacity-40 whitespace-nowrap"
          title="Обидва замовлення справжні — зняти позначку дубля й дати номер"
        >
          {busy ? '…' : 'не дубль'}
        </button>
      )}
      {failed && <span className="text-red-400 text-xs">{failed}</span>}
      {open && (
        <EditOrder id={id} warehouses={warehouses} me={me ?? null}
          onClose={() => setOpen(false)} />
      )}
    </div>
  )
}
