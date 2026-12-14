'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { MAX_SET_PIECES } from '@/lib/order-sets'

const money = (n: number) =>
  n.toLocaleString('uk-UA', { maximumFractionDigits: 0 }) + ' ₴'

/**
 * Кількість сетів у заявці — з можливістю виправити.
 *
 * Про кількість домовляються в розмові, вже після того, як сайт прийняв
 * заявку: «на сайті один, а треба три». Виправляти це в Бітріксі нема де
 * (позицій у такій угоді немає), тож правимо тут — двома кнопками, не
 * відкриваючи жодної картки, бо оператор робить це з телефоном біля вуха.
 */
export default function SetPieces({ id, pieces, amount, price, edited, readOnly }: {
  id: string
  pieces: number
  amount: number
  /** Ціна одного сету — щоб сума мінялась під рукою, ще до відповіді сервера */
  price: number
  /** Кількість уже уточнював оператор, а не вирахувана з суми */
  edited: boolean
  readOnly: boolean
}) {
  const router = useRouter()
  const [value, setValue] = useState(pieces)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warn, setWarn] = useState('')

  // Коли кількість змінив хтось інший, сторінка приносить нове число
  const [seen, setSeen] = useState(pieces)
  if (pieces !== seen) { setSeen(pieces); setValue(pieces) }

  async function save(next: number) {
    if (next < 1 || next > MAX_SET_PIECES || next === value) return
    const before = value
    setValue(next)          // показуємо одразу: чекати відповіді нема коли
    setBusy(true); setError(''); setWarn('')
    try {
      const r = await fetch(`/api/orders/${id}/set-pieces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pieces: next }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setValue(before); setError(d.error || 'Не вдалося зберегти'); return }
      if (!d.bitrix) setWarn('у Бітріксі сума лишилась старою')
      router.refresh()
    } catch {
      setValue(before)
      setError('Немає зв’язку — спробуйте ще')
    } finally {
      setBusy(false)
    }
  }

  if (readOnly) {
    return (
      <>
        <span className="text-white font-semibold">{pieces} шт</span>
        <span className="block text-zinc-500 text-xs">{money(amount)}</span>
      </>
    )
  }

  const shown = value === pieces ? amount : value * price

  return (
    <div className="inline-flex flex-col items-end gap-0.5">
      <div className="inline-flex items-center gap-1">
        <button type="button" disabled={busy || value <= 1} onClick={() => save(value - 1)}
          aria-label="На один сет менше"
          className="w-6 h-6 rounded-md bg-zinc-800 hover:bg-zinc-700 disabled:opacity-30
                     text-zinc-300 leading-none">−</button>
        <span className={`min-w-[2.5rem] text-center font-semibold ${edited ? 'text-amber-300' : 'text-white'}`}
          title={edited ? 'Кількість уточнив оператор' : 'Кількість із суми заявки'}>
          {value} шт
        </span>
        <button type="button" disabled={busy || value >= MAX_SET_PIECES} onClick={() => save(value + 1)}
          aria-label="На один сет більше"
          className="w-6 h-6 rounded-md bg-zinc-800 hover:bg-zinc-700 disabled:opacity-30
                     text-zinc-300 leading-none">+</button>
      </div>
      <span className="text-zinc-500 text-xs">{money(shown)}</span>
      {error && <span className="text-red-400 text-xs">⚠ {error}</span>}
      {warn && <span className="text-zinc-600 text-xs">{warn}</span>}
    </div>
  )
}
