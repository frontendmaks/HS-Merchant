import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ bitrix: vi.fn() }))
vi.mock('@/lib/bitrix', () => ({ bitrix: mocks.bitrix }))

import { ensureSetItem, pushSetToDeal } from '@/lib/set-items'
import { SET_CODE_1C, isSetOrder } from '@/lib/order-sets'

type State = {
  order: Record<string, unknown> | null
  /** Позиції, які вже є в замовленні */
  items: { id: string; title: string | null; ordered_qty: number }[]
  products: Record<string, unknown>[]
}

const CARD = {
  id: 'prod-1c', name: 'Різдвяний сет', external_id: '976823', unit: 'шт',
  uid_1c: '2936100c-e8b9-11f1-869d-d45d6408b3ce',
}

function fakeDb(state: State) {
  const seen: {
    inserted: Record<string, unknown> | null
    updated: Record<string, unknown> | null
  } = { inserted: null, updated: null }

  const answer = (table: string) => table === 'order_items'
    ? { data: state.items, error: null }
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
        update: (row: Record<string, unknown>) => {
          seen.updated = row
          return { ...q, eq: async () => ({ error: null }) }
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        then: (ok: any, no: any) => Promise.resolve(answer(table)).then(ok, no),
      }
      return q
    },
  }
  return { db: db as unknown as Parameters<typeof ensureSetItem>[0], seen }
}

/** Бітрікс: каталог знає сет, решта викликів просто вдаються */
beforeEach(() => {
  vi.clearAllMocks()
  mocks.bitrix.mockImplementation(async (method: string) =>
    method === 'crm.product.list' ? [{ ID: '24018' }] : true)
})

describe('сет в угоді', () => {
  it('ставить рядок товару й знімає ручний режим суми', async () => {
    const { db } = fakeDb({ order: null, items: [], products: [CARD] })
    const res = await pushSetToDeal(
      db, { deal_title: 'Передзамовлення - Різдвяний сет', bitrix_deal_id: 205684 }, 3)

    expect(res.error).toBeUndefined()
    expect(mocks.bitrix).toHaveBeenCalledWith('crm.deal.productrows.set', {
      id: 205684, rows: [{ PRODUCT_ID: 24018, PRICE: 3290, QUANTITY: 3 }],
    })
    /* Без цього Бітрікс тримає в сумі нуль, який сам же туди й поставив */
    expect(mocks.bitrix).toHaveBeenCalledWith('crm.deal.update', {
      id: 205684, fields: { IS_MANUAL_OPPORTUNITY: 'N' },
    })
  })

  it('без товару в каталозі Бітрікса каже, чого бракує', async () => {
    mocks.bitrix.mockImplementation(async (method: string) =>
      method === 'crm.product.list' ? [] : true)
    const { db } = fakeDb({ order: null, items: [], products: [CARD] })
    const res = await pushSetToDeal(
      db, { deal_title: 'Передзамовлення - Різдвяний сет', bitrix_deal_id: 1 }, 1)
    expect(res.card).toBeUndefined()
    expect(res.error).toContain(CARD.uid_1c)
  })
})

describe('позиція сету перед бланком', () => {
  it('дописує сет товаром із 1С, кількістю з розмови', async () => {
    const { db, seen } = fakeDb({
      order: {
        deal_title: 'Передзамовлення Оля - Різдвяний сет',
        total: 0, set_pieces: 3, bitrix_deal_id: 205684,
      },
      items: [], products: [CARD],
    })
    expect(await ensureSetItem(db, 'order')).toEqual({})
    expect(seen.inserted).toMatchObject({
      title: 'Різдвяний сет', product_id: 'prod-1c', product_external_id: '976823',
      ordered_qty: 3, price_per_unit: 3290, ordered_total: 9870,
      /* Позиція стала в угоді — отже, синхронізація принесе той самий
         рядок і має замінити наш, а не додати другий */
      source: 'site',
    })
  })

  it('коли угода позицію не взяла, рядок лишається нашим', async () => {
    mocks.bitrix.mockImplementation(async (method: string) => {
      if (method === 'crm.product.list') return [{ ID: '24018' }]
      throw new Error('Бітрікс мовчить')
    })
    const { db, seen } = fakeDb({
      order: {
        deal_title: 'Передзамовлення - Різдвяний сет',
        total: 3290, set_pieces: null, bitrix_deal_id: 7,
      },
      items: [], products: [CARD],
    })
    expect(await ensureSetItem(db, 'order')).toEqual({})
    /* `manual` синхронізація не чіпає: інакше бланк спорожнів би на
       першому ж проході, бо позицій в угоді так і немає */
    expect(seen.inserted).toMatchObject({ source: 'manual', ordered_qty: 1 })
  })

  it('кількість без розмови рахується з суми угоди', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення - Новорічний сет', total: 8580, set_pieces: null },
      items: [],
      products: [{ ...CARD, name: 'Новорічний сет', external_id: '976824' }],
    })
    await ensureSetItem(db, 'order')
    expect(seen.inserted).toMatchObject({ ordered_qty: 2, ordered_total: 8580 })
  })

  it('зібране руками не чіпає, але угода кількість дістає', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення - Різдвяний сет', total: 0, set_pieces: 1, bitrix_deal_id: 9 },
      items: [{ id: 'a', title: 'Ковбаса домашня', ordered_qty: 2 }], products: [CARD],
    })
    expect(await ensureSetItem(db, 'order')).toEqual({})
    /* Оператор склав замовлення сам — переписувати складене не можна */
    expect(seen.inserted).toBeNull()
    expect(seen.updated).toBeNull()
    /* А в угоді сет має стояти: з нього рахується сума й бере номенклатуру 1С */
    expect(mocks.bitrix).toHaveBeenCalledWith('crm.deal.productrows.set', {
      id: 9, rows: [{ PRODUCT_ID: 24018, PRICE: 3290, QUANTITY: 1 }],
    })
  })

  it('уже дописану позицію сету оновлює, а не дублює', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення - Різдвяний сет', total: 0, set_pieces: 3, bitrix_deal_id: 9 },
      items: [{ id: 'set-line', title: 'Різдвяний сет', ordered_qty: 1 }], products: [CARD],
    })
    expect(await ensureSetItem(db, 'order')).toEqual({})
    expect(seen.inserted).toBeNull()
    expect(seen.updated).toMatchObject({ ordered_qty: 3, ordered_total: 9870 })
  })

  it('звичайного замовлення не стосується', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Замовлення з сайту', total: 500, set_pieces: null },
      items: [], products: [CARD],
    })
    await ensureSetItem(db, 'order')
    expect(seen.inserted).toBeNull()
  })

  it('без картки з 1С каже, чому бланк не пішов', async () => {
    const { db, seen } = fakeDb({
      order: { deal_title: 'Передзамовлення - Різдвяний сет', total: 0, set_pieces: 1 },
      items: [], products: [],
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
