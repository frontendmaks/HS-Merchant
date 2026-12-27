import { describe, it, expect, vi, beforeEach } from 'vitest'

const promCalls: number[] = []
let promAnswer: Record<string, unknown> | Error = {}

vi.mock('@/lib/prom-api', () => ({
  promProduct: vi.fn(async (id: number) => {
    promCalls.push(id)
    if (promAnswer instanceof Error) throw promAnswer
    return promAnswer
  }),
}))

import { promChatProducts, promProductRef, siteProductUrl } from '@/lib/chat-products'

/** Проста підробка: що лежить у кеші й що в наших товарах */
function fakeDb(cached: Record<string, unknown>[], ours: Record<string, unknown>[]) {
  const upserts: Record<string, unknown>[] = []
  const db = {
    upserts,
    from: (table: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q: any = {
        select: () => q,
        eq: () => q,
        in: async () => ({ data: table === 'products' ? ours : cached }),
        upsert: async (row: Record<string, unknown>) => { upserts.push(row); return { error: null } },
      }
      return q
    },
  }
  return db
}

beforeEach(() => { promCalls.length = 0; promAnswer = {} })

describe('товар, про який питають у чаті', () => {
  it('упізнає картку товару Prom і лишає решту тексту', () => {
    expect(promProductRef('↪ Питання щодо товару (Prom №3279804304)')).toBe('3279804304')
    expect(promProductRef('↪ Питання щодо замовлення №440020110')).toBeNull()
    /* Номер усередині написаного покупцем — це його слова, не картка */
    expect(promProductRef('а що з Prom №123 ?')).toBeNull()
  })

  it('посилання веде на картку товару на сайті', () => {
    expect(siteProductUrl('886488')).toBe('https://halytska-svizhyna.ua/?p=886488')
    expect(siteProductUrl(null)).toBeNull()
  })

  it('бере назву, ціну й залишок з нашого каталогу', async () => {
    const db = fakeDb(
      [{ item_id: '3279804304', external_id: '886488', name: 'Стейк “Ті-боун” Dry-Aged, 500 г' }],
      [{ external_id: '886488', name: 'Стейк “Ті-боун” Dry-Aged', price: '1350.00', stock: '4.050', status: 'active' }],
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = await promChatProducts(db as any, ['3279804304'])
    const p = out.get('3279804304')

    expect(p?.name).toBe('Стейк “Ті-боун” Dry-Aged')
    expect(p?.price).toBe(1350)
    expect(p?.stock).toBe(4.05)
    expect(p?.active).toBe(true)
    expect(p?.href).toBe('https://halytska-svizhyna.ua/?p=886488')
    /* Відоме не перепитуємо в майданчика */
    expect(promCalls).toEqual([])
  })

  it('невідомий номер питає в Prom один раз і запам’ятовує', async () => {
    promAnswer = { id: 3308286006, external_id: '976609', name: 'Різдвяний сет' }
    const db = fakeDb([], [{ external_id: '976609', name: 'Різдвяний сет', price: '3290.00', stock: '8.000', status: 'inactive' }])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = await promChatProducts(db as any, ['3308286006', '3308286006'])

    expect(promCalls).toEqual([3308286006])
    expect(db.upserts[0]).toMatchObject({ channel: 'prom', item_id: '3308286006', external_id: '976609' })
    expect(out.get('3308286006')?.name).toBe('Різдвяний сет')
    /* Знятий з продажу видно одразу — щоб не обіцяти те, чого немає */
    expect(out.get('3308286006')?.active).toBe(false)
  })

  it('мовчання майданчика не ламає розмову', async () => {
    promAnswer = new Error('Prom мовчить')
    const db = fakeDb([], [])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = await promChatProducts(db as any, ['999'])
    expect(out.size).toBe(0)
  })
})
