'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { EffectiveWarehouse } from '@/lib/delivery-periods'

/**
 * Рядок складу: вікна доставки й час прийому.
 *
 * Правка зберігається окремо від того, що віддав сайт, тож нічна
 * синхронізація її не затре. Порожнє поле означає «як на сайті» — так
 * власну правку можна зняти, а не лише поставити іншу.
 */
export default function PeriodEditor({
  row, readOnly, title,
}: { row: EffectiveWarehouse; readOnly: boolean; title: string }) {
  const router = useRouter()
  const [accept, setAccept] = useState(row.acceptUntil)
  const [slots, setSlots] = useState<Record<string, string>>(
    Object.fromEntries(row.slots.map(s => [s.id, s.label])),
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const dirty = accept !== row.acceptUntil
    || row.slots.some(s => (slots[s.id] ?? '') !== s.label)

  async function save() {
    setSaving(true); setError(null); setSaved(false)
    try {
      /*
       * Надсилаємо лише те, що справді чіпали.
       *
       * Інакше правка однієї клітинки заморожувала б усю картку: решта
       * полів лягла б у власні значення зі своїми теперішніми числами,
       * і коли сайт колись змінить години, наша копія мовчки їх переб'є.
       * Те, чого не торкались, лишається за сайтом.
       */
      const changed: Record<string, string> = {}
      for (const s of row.slots) {
        if ((slots[s.id] ?? '') !== s.label) changed[s.id] = slots[s.id] ?? ''
      }

      const res = await fetch('/api/delivery-periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          warehouse: row.warehouse,
          ...(accept !== row.acceptUntil ? { acceptUntil: accept } : {}),
          ...(Object.keys(changed).length ? { slots: changed } : {}),
        }),
      })
      const body = await res.json().catch(() => ({})) as {
        error?: string
        periods?: { slots?: Record<string, string>; acceptUntil?: string } | null
      }
      if (!res.ok) { setError(body.error ?? 'Не вдалося зберегти'); return }

      /* Показуємо те, що справді збереглось: сервер міг причесати запис */
      if (body.periods?.slots) {
        setSlots(prev => ({ ...prev, ...body.periods!.slots }))
      }
      setSaved(true)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-3 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-medium text-white">{title}</h2>
        {row.slots.some(s => s.manual) || row.acceptManual ? (
          <span className="text-amber-400 text-xs">поправлено руками</span>
        ) : (
          <span className="text-zinc-500 text-xs">як на сайті</span>
        )}
      </div>

      <div>
        <div className="text-zinc-400 text-xs mb-1.5">Періоди доставки</div>
        <div className="flex flex-wrap gap-2">
          {row.slots.length === 0 && (
            <span className="text-zinc-500 text-sm">сайт не віддав жодного</span>
          )}
          {row.slots.map(s => (
            <label key={s.id} className="flex items-center gap-1.5">
              <span className="text-zinc-500 text-xs w-10 shrink-0 text-right">№{s.id}</span>
              <input
                value={slots[s.id] ?? ''}
                disabled={readOnly || saving}
                onChange={e => setSlots({ ...slots, [s.id]: e.target.value })}
                placeholder="14:00-18:00"
                className={`w-32 bg-zinc-950 border rounded px-2 py-1 text-sm text-white
                            disabled:text-zinc-400 ${
                  s.manual ? 'border-amber-900' : 'border-zinc-700'}`}
              />
            </label>
          ))}
        </div>
      </div>

      <div>
        <div className="text-zinc-400 text-xs mb-1.5">
          Приймаємо замовлення на сьогодні до
        </div>
        <div className="flex items-center gap-2">
          <input
            value={accept}
            disabled={readOnly || saving}
            onChange={e => setAccept(e.target.value)}
            placeholder="18:00"
            className={`w-24 bg-zinc-950 border rounded px-2 py-1 text-sm text-white
                        disabled:text-zinc-400 ${
              row.acceptManual ? 'border-amber-900' : 'border-zinc-700'}`}
          />
          <span className="text-zinc-500 text-xs">
            пізніше — найближчий можливий день уже завтра
          </span>
        </div>
      </div>

      {!readOnly && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={save}
            disabled={!dirty || saving}
            className="px-3 py-1 rounded text-sm font-medium bg-red-700 text-white
                       enabled:hover:bg-red-600 disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {saving ? 'Зберігаю…' : 'Зберегти'}
          </button>
          {saved && !dirty && <span className="text-emerald-400 text-xs">збережено</span>}
          {error && <span className="text-red-400 text-xs">{error}</span>}
        </div>
      )}
    </div>
  )
}
