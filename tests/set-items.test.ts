import { describe, it, expect } from 'vitest'
import { ensureSetItem } from '@/lib/set-items'
import { SET_CODE_1C, isSetOrder } from '@/lib/order-sets'

type State = {
  order: Record<string, unknown> | null
  items: number
  products: { id: string; name: string; external_id: string; unit: string }[]
}

const CARD = {
  id: 'prod-1c', name: 'Різдвяний сет', external_id: '976823', unit: 'шт',
}

/** Остання вставка — те, заради чого все й робиться */
function fakeDb(state: State) {
  const seen: { inserted: Record<string, unknown> | null } = { inserted: null }
  const answer = (table: string) => table === 'order_items'
    ? { count: state.items, data: null, error: null }
    : { data: state.products, error: null }

  const db = {
    from: (table: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q: any = {
        select: () => q, eq: () => q, not: () => q, limit: () => q,
        maybeSingle: async () => ({ data: state.order, error: null }),
        insert: async (row: Record<string, unknown>) => {
          seen.inserted = row
          return { error: null }
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        then: (ok: any, no: any) => Promise.resolve(answer(table)).then(ok, no),
      }
      return q
    },
  }
  return { db: db as unknown as Parameters<typeof ensureSetItem>[0], seen }
}

describe('позиція сету перед бланком', () => {
  it('дописує сет товаром із 1С, кількістю з розмови', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення Оля - Різдвяний сет', total: 0, set_pieces: 3 },
      items: 0, products: [CARD],
    })
    expect(await ensureSetItem(db, 'order')).toEqual({})
    expect(seen.inserted).toMatchObject({
      title: 'Різдвяний сет', product_id: 'prod-1c', product_external_id: '976823',
      ordered_qty: 3, price_per_unit: 3290, ordered_total: 9870,
      /* Не «site»: синхронізація з Бітріксом щоразу стирає сайтові рядки,
         а позицій у цій угоді немає — рядок зникав би на першому проході */
      source: 'manual',
    })
  })

  it('кількість без розмови рахується з суми угоди', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення - Новорічний сет', total: 8580, set_pieces: null },
      items: 0, products: [{ ...CARD, name: 'Новорічний сет', external_id: '976824' }],
    })
    await ensureSetItem(db, 'order')
    expect(seen.inserted).toMatchObject({ ordered_qty: 2, ordered_total: 8580 })
  })

  it('зібране руками не чіпає', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення - Різдвяний сет', total: 0, set_pieces: 1 },
      items: 4, products: [CARD],
    })
    expect(await ensureSetItem(db, 'order')).toEqual({})
    expect(seen.inserted).toBeNull()
  })

  it('звичайного замовлення не стосується', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Замовлення з сайту', total: 500, set_pieces: null },
      items: 0, products: [CARD],
    })
    await ensureSetItem(db, 'order')
    expect(seen.inserted).toBeNull()
  })

  it('без картки з 1С каже, чому бланк не пішов', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення - Різдвяний сет', total: 0, set_pieces: 1 },
      items: 0, products: [],
    })
    const res = await ensureSetItem(db, 'order')
    expect(res.error).toContain(SET_CODE_1C['Різдвяний сет'])
    expect(seen.inserted).toBeNull()
  })
})

describe('що вважаємо сетом', () => {
  it('упізнає за назвою угоди', () => {
    expect(isSetOrder({ deal_title: 'Передзамовлення Оля - Новорічний сет' })).toBe(true)
    expect(isSetOrder({ deal_title: 'Замовлення з сайту' })).toBe(false)
    expect(isSetOrder({ deal_title: null })).toBe(false)
  })
})
