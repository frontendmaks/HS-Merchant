'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Цифра з кабінету, внесена руками.
 *
 * Для Prom і MauDau іншого джерела немає: балансу вони через API не
 * віддають. Тому поле мале й стоїть поруч із посиланням на кабінет —
 * подивився там, переписав сюди. Дата під ним каже, наскільки цифрі
 * можна вірити.
 */
export default function ManualBalance({
  platform, amount, notedAt, readOnly,
}: {
  platform: string
  amount: number | null
  notedAt: string | null
  readOnly: boolean
}) {
  const router = useRouter()
  const [draft, setDraft] = useState(amount != null ? String(amount) : '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    const value = Number(draft.replace(',', '.').replace(/\s/g, ''))
    if (!Number.isFinite(value)) { setError('Потрібне число'); return }
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/balances', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform, amount: value }),
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || 'Не вдалося зберегти')
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не вдалося зберегти')
    } finally {
      setSaving(false)
    }
  }

  if (readOnly) return null

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <input
        inputMode="decimal"
        value={draft}
        onChange={e => setDraft(e.target.value)}
        placeholder="Баланс із кабінету"
        className="bg-zinc-800 border border-zinc-700 text-white text-sm rounded-lg px-3 py-1.5
                   w-44 placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
      />
      <button
        onClick={save}
        disabled={saving || draft.trim() === ''}
        className="px-3 py-1.5 rounded-lg text-sm bg-zinc-800 text-zinc-300 hover:text-white
                   hover:bg-zinc-700 disabled:opacity-50 transition-colors"
      >
        {saving ? 'Зберігаю…' : 'Записати'}
      </button>
      {notedAt && (
        <span className="text-xs text-zinc-600">
          внесено {new Date(notedAt).toLocaleString('uk-UA', {
            timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
          })}
        </span>
      )}
      {error && <span className="text-xs text-red-400">{error}</span>}
    </div>
  )
}
