import { describe, it, expect, vi } from 'vitest'
import { numberHeldByOther } from '@/lib/number-register'

/** Замовлення дня з таким номером — як їх бачить запит */
function db(rows: Record<string, unknown>[]) {
  const seen: Record<string, unknown> = {}
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = {
    select: () => q,
    eq: (col: string, v: unknown) => { seen[col] = v; return q },
    neq: (col: string, v: unknown) => { seen[`neq:${col}`] = v; return q },
    limit: async () => ({ data: rows }),
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: { from: () => q } as any, seen }
}

describe('номер ящика тримає лише один', () => {
  it('знаходить чуже замовлення під тим самим числом', async () => {
    const { db: service } = db([{ id: 'b', external_id: 'BX-2', customer_name: 'Оксана' }])

    expect(await numberHeldByOther(service, { date: '2026-12-24', number: 7 }))
      .toEqual({ external_id: 'BX-2', customer_name: 'Оксана' })
  })

  it('власний номер замовлення чужим не вважає', async () => {
    const { db: service } = db([{ id: 'a', external_id: 'BX-1', customer_name: 'Марія' }])

    expect(await numberHeldByOther(service, { date: '2026-12-24', number: 7, exceptOrderId: 'a' }))
      .toBeNull()
  })

  it('скасовані з розгляду викидає ще в запиті', async () => {
    const { db: service, seen } = db([])

    expect(await numberHeldByOther(service, { date: '2026-12-24', number: 7 })).toBeNull()
    expect(seen['neq:status']).toBe('Скасовано')
    expect(seen.manual_number).toBe(7)
    expect(seen.delivery_date).toBe('2026-12-24')
  })

  it('вільне число нікому не належить', async () => {
    const { db: service } = db([])
    expect(await numberHeldByOther(service, { date: '2026-12-25', number: 99 })).toBeNull()
  })
})

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
