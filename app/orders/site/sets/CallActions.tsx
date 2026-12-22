'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CALL_LABEL, type CallStatus } from '@/lib/order-sets'

/**
 * Що вийшло з дзвінка — трьома кнопками.
 *
 * Підтвердження просить день — без нього сет не може піти на склад.
 * Період і склад тут же поруч, але не обов'язкові: про годину
 * домовляються потім, окремим дзвінком ближче до дня доставки, і
 * вимагати її одразу означало б не дати підтвердити заявку, у якій усе
 * інше вже з'ясовано. Доки періоду немає, картка чекає в «Нових
 * замовленнях»: саме по ньому й по складу вона знаходить свою
 * комплектацію, а бланк — чат складу.
 */
export default function CallActions({
  id, status, readOnly, minDate, address, warehouse, warehouses, date: planned, slot: plannedSlot,
}: {
  id: string
  status: CallStatus | null
  readOnly: boolean
  /** Раніше за завтра не везуть: сьогоднішній прийом уже закрито */
  minDate: string
  address: string | null
  /** Склад, уже відомий замовленню */
  warehouse: string | null
  warehouses: string[]
  /** Те, про що вже домовились, — щоб форма відкривалась із ним */
  date: string | null
  slot: string | null
}) {
  const router = useRouter()
  const [picking, setPicking] = useState(false)
  const [date, setDate] = useState(planned ?? '')
  const [slot, setSlot] = useState(plannedSlot ?? '')
  const [slots, setSlots] = useState<string[]>(plannedSlot ? [plannedSlot] : [])
  const [place, setPlace] = useState(warehouse ?? '')
  const [pinned, setPinned] = useState(!!warehouse)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  /**
   * Склад і періоди — тим самим запитом, що й у ручному замовленні.
   *
   * Склад виходить з адреси, а вікна належать складу: Гуртівня возить
   * до двадцятої двома, решта — трьома. Пропонувати оператору чужі
   * означало б зіпсувати замовлення вибором.
   */
  async function refresh(when: string, chosen: string, byHand: boolean) {
    setBusy(true)
    try {
      const r = await fetch('/api/orders/manual/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, date: when, warehouse: chosen || null, pinned: byHand }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setError(d.error || 'Не вдалося дізнатись періоди'); return }

      const fromAddress = (d.warehouse as string | null) ?? null
      const own = byHand && chosen ? chosen : fromAddress || chosen
      if (own) setPlace(own)
      setNote(d.note ?? (fromAddress && !byHand ? `За адресою: ${fromAddress}` : ''))

      const free = (d.slots ?? [])
        .filter((s: { available: boolean }) => s.available)
        .map((s: { label: string }) => s.label)
      setSlots(free)
      if (slot && !free.includes(slot)) setSlot('')
    } catch {
      setError('Немає зв’язку — спробуйте ще')
    } finally {
      setBusy(false)
    }
  }

  async function open() {
    setPicking(true)
    setError('')
    await refresh(date || minDate, warehouse ?? '', !!warehouse)
  }

  async function send(next: CallStatus | null) {
    setBusy(true)
    setError('')
    try {
      const r = await fetch(`/api/orders/${id}/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          next === 'confirmed'
            ? { status: next, date, slot, warehouse: place || null }
            : { status: next },
        ),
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

  if (picking) {
    return (
      <div className="flex flex-col gap-2 min-w-[210px]">
        <label className="text-zinc-400 text-xs">День, про який домовились</label>
        <input type="date" value={date} min={minDate}
          onChange={e => { setDate(e.target.value); refresh(e.target.value, place, pinned) }}
          className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-white" />

        <label className="text-zinc-400 text-xs">Склад, звідки поїде</label>
        <select value={place}
          onChange={e => { setPlace(e.target.value); setPinned(true); refresh(date, e.target.value, true) }}
          className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-white">
          <option value="">— оберіть склад —</option>
          {warehouses.map(w => <option key={w} value={w}>{w}</option>)}
        </select>
        {note && <span className="text-zinc-500 text-xs">{note}</span>}

        <label className="text-zinc-400 text-xs">
          Період доставки <span className="text-zinc-600">— можна пізніше</span>
        </label>
        <select value={slot} onChange={e => setSlot(e.target.value)}
          className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-white">
          <option value="">— оберіть період —</option>
          {slots.map(s => <option key={s} value={s}>{s}</option>)}
        </select>

        <div className="flex gap-2">
          <button disabled={busy || !date} onClick={() => send('confirmed')}
            className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs
                       font-semibold rounded-lg px-3 py-1.5">
            {status === 'confirmed' ? 'Зберегти' : 'Підтвердити'}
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

  if (status === 'confirmed' || status === 'declined') {
    return (
      <div className="space-y-1">
        <span className={status === 'confirmed' ? 'text-emerald-400 text-sm' : 'text-red-400 text-sm'}>
          {CALL_LABEL[status]}
        </span>
        {status === 'confirmed' && (
          <>
            {/* Період у підтверджених сетів часто порожній: доти про нього
                не питали, а без нього картка не їде в комплектацію */}
            {!plannedSlot && (
              <span className="block text-amber-400 text-xs">немає періоду доставки</span>
            )}
            <button disabled={busy} onClick={open}
              className="block text-zinc-500 hover:text-zinc-300 text-xs">
              {plannedSlot ? 'змінити день / період' : 'проставити період'}
            </button>
          </>
        )}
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

  return (
    <div className="flex flex-col gap-1.5 min-w-[160px]">
      {status === 'no_answer' && <span className="text-amber-400 text-xs">Не додзвонились — спробуйте ще</span>}
      <div className="flex flex-wrap gap-1.5">
        <button disabled={busy} onClick={open}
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
