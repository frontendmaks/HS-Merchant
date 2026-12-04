'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CALL_LABEL, type CallStatus } from '@/lib/order-sets'

/**
 * Що вийшло з дзвінка — трьома кнопками.
 *
 * Підтвердження просить день: без нього сет не може піти на склад, а
 * питати про день пізніше означає дзвонити клієнту вдруге.
 */
export default function CallActions({ id, status, readOnly, minDate }: {
  id: string
  status: CallStatus | null
  readOnly: boolean
  /** Раніше за завтра не везуть: сьогоднішній прийом уже закрито */
  minDate: string
}) {
  const router = useRouter()
  const [picking, setPicking] = useState(false)
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function send(next: CallStatus | null, day?: string) {
    setBusy(true)
    setError('')
    try {
      const r = await fetch(`/api/orders/${id}/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: next, date: day }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setError(d.error || 'Не вдалося зберегти'); return }
      setPicking(false)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  if (readOnly) {
    return <span className="text-zinc-400 text-xs">{status ? CALL_LABEL[status] : 'Не дзвонили'}</span>
  }

  if (status === 'confirmed' || status === 'declined') {
    return (
      <div className="space-y-1">
        <span className={status === 'confirmed' ? 'text-emerald-400 text-sm' : 'text-red-400 text-sm'}>
          {CALL_LABEL[status]}
        </span>
        {status === 'declined' && (
          <button disabled={busy} onClick={() => send(null)}
            className="block text-zinc-500 hover:text-zinc-300 text-xs">
            повернути в обдзвін
          </button>
        )}
        {error && <span className="block text-red-400 text-xs">⚠ {error}</span>}
      </div>
    )
  }

  if (picking) {
    return (
      <div className="flex flex-col gap-2 min-w-[180px]">
        <label className="text-zinc-400 text-xs">День доставки, про який домовились</label>
        <input type="date" value={date} min={minDate} onChange={e => setDate(e.target.value)}
          className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-white" />
        <div className="flex gap-2">
          <button disabled={busy || !date} onClick={() => send('confirmed', date)}
            className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs
                       font-semibold rounded-lg px-3 py-1.5">
            Підтвердити
          </button>
          <button disabled={busy} onClick={() => setPicking(false)}
            className="text-zinc-400 hover:text-white text-xs px-2">
            Скасувати
          </button>
        </div>
        {error && <span className="text-red-400 text-xs">⚠ {error}</span>}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1.5 min-w-[160px]">
      {status === 'no_answer' && <span className="text-amber-400 text-xs">Не додзвонились — спробуйте ще</span>}
      <div className="flex flex-wrap gap-1.5">
        <button disabled={busy} onClick={() => setPicking(true)}
          className="bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-xs rounded-lg px-2.5 py-1.5">
          ✓ Підтверджено
        </button>
        <button disabled={busy} onClick={() => send('no_answer')}
          className="bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs rounded-lg px-2.5 py-1.5">
          Не додзвонились
        </button>
        <button disabled={busy}
          onClick={() => { if (confirm('Клієнт відмовився? Замовлення й угоду буде скасовано.')) send('declined') }}
          className="bg-red-500/15 hover:bg-red-500/25 text-red-300 text-xs rounded-lg px-2.5 py-1.5">
          ✕ Відмова
        </button>
      </div>
      {error && <span className="text-red-400 text-xs">⚠ {error}</span>}
    </div>
  )
}
