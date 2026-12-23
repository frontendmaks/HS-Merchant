import { it, expect } from 'vitest'
import { bitrix } from '@/lib/bitrix'

const kind = (key: string) => {
  if (!key) return 'порожній'
  if (key.startsWith('wc_order_')) return 'wc_order_ (сайт)'
  if (key.startsWith('МР-')) return 'МР- (ручне)'
  if (key.startsWith('BX-')) return 'BX- (передзамовлення)'
  if (/^\d+$/.test(key)) return 'число'
  return 'інше'
}

it('ключі угод і чи їх рухала 1С', async () => {
  for (const day of ['2026-12-23', '2026-12-24']) {
    const stats = new Map<string, { all: number; by1c: number }>()
    let start = 0
    for (;;) {
      const res = await bitrix<Record<string, unknown>[] & { next?: number }>('crm.deal.list', {
        filter: { CATEGORY_ID: 1, '>=UF_CRM_1606047095': `${day}T00:00:00+02:00`, '<=UF_CRM_1606047095': `${day}T23:59:59+02:00` },
        select: ['ID', 'UF_ORDER_KEY', 'STAGE_ID', 'MOVED_BY_ID', 'TITLE'],
        start,
      })
      const list = (res ?? []) as unknown as Record<string, unknown>[]
      if (!list.length) break
      for (const d of list) {
        const k = kind(String(d.UF_ORDER_KEY ?? ''))
        const s = stats.get(k) ?? { all: 0, by1c: 0 }
        s.all++
        if (String(d.MOVED_BY_ID) === '120') s.by1c++
        stats.set(k, s)
      }
      if (list.length < 50) break
      start += 50
      if (start > 400) break
    }
    for (const [k, s] of [...stats].sort((a, b) => b[1].all - a[1].all)) {
      console.log(`K ${day} ${k}: усього ${s.all}, останньою рухала 1С у ${s.by1c}`)
    }
  }
  expect(true).toBe(true)
}, 900000)
