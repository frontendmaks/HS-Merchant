import { describe, it, expect, vi, beforeEach } from 'vitest'

const calls: { method: string; params: Record<string, unknown> }[] = []
let dealFields: Record<string, unknown> = {}
/** Коли угоди різні — ключ за номером угоди */
let dealsById: Record<number, Record<string, unknown>> = {}

vi.mock('@/lib/bitrix', () => ({
  bitrix: vi.fn(async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })
    if (method === 'crm.deal.get') return dealsById[Number(params.ID)] ?? dealFields
    if (method === 'crm.deal.list') {
      const want = ((params.filter as Record<string, unknown>)?.['@ID'] ?? []) as number[]
      return want.map(id => ({ ID: String(id), ...(dealsById[id] ?? dealFields) }))
    }
    if (method === 'crm.deal.add') return 900001
    return true
  }),
}))

const { updateDealChecked } = vi.hoisted(() => ({ updateDealChecked: vi.fn(async () => {}) }))
vi.mock('@/lib/bitrix-deal', async orig => ({
  ...(await orig<typeof import('@/lib/bitrix-deal')>()),
  updateDealChecked,
}))

vi.mock('@/lib/set-items', () => ({
  setCard: vi.fn(async () => ({ card: { id: 'p1', name: 'Різдвяний сет', external_id: '1', unit: 'шт', bitrixId: 24018, price: 3290 } })),
  putSetRow: vi.fn(async () => {}),
}))

import { readFileSync } from 'node:fs'
import { freshDealForSet, manualKey, needsFreshDeal, isPreorderDeal, sweepPreorderDeals } from '@/lib/set-fresh-deal'

const updates: Record<string, unknown>[] = []

function fakeDb(order: Record<string, unknown> | null) {
  return {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: order }) }) }),
      update: (patch: Record<string, unknown>) => {
        updates.push(patch)
        return { eq: async () => ({ error: null }) }
      },
    }),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any
}

const ORDER = {
  id: 'o1', external_id: 'BX-205339', bitrix_deal_id: 205339,
  deal_title: 'Передзамовлення Марина - Різдвяний сет',
  manual_number: 10, delivery_date: '2026-12-24', total: 3290, set_pieces: null,
}

beforeEach(() => {
  calls.length = 0
  updates.length = 0
  updateDealChecked.mockClear()
  dealFields = { TITLE: 'Передзамовлення Марина - Різдвяний сет', CONTACT_ID: 77, UF_ORDER_KEY: 'BX-205339' }
  dealsById = {}
})

describe('сет переїжджає на свіжу угоду', () => {
  it('ключ складається з дня доставки й номера ящика', () => {
    expect(manualKey('2026-12-24', 10)).toBe('МР-24.12-10')
  })

  it('створює угоду з ручним ключем і переводить на неї замовлення', async () => {
    const { deal, error } = await freshDealForSet(fakeDb(ORDER), 'o1')

    expect(error).toBeUndefined()
    expect(deal).toEqual({ dealId: 900001, created: true })

    const add = calls.find(c => c.method === 'crm.deal.add')
    const fields = add?.params.fields as Record<string, unknown>
    expect(fields.UF_ORDER_KEY).toBe('МР-24.12-10')
    expect(fields.UF_CRM_1607510002583).toBe('10')
    expect(fields.STAGE_ID).toBe('C1:2')
    expect(fields.CONTACT_ID).toBe(77)

    expect(updates[0]).toMatchObject({ bitrix_deal_id: 900001, external_id: 'BX-900001' })
    expect(updateDealChecked).toHaveBeenCalledWith(205339, expect.objectContaining({
      STAGE_ID: 'C1:LOSE', UF_ORDER_KEY: 'BX-205339-stara',
    }))
  })

  it('угоду з ручним ключем лишає як є', async () => {
    dealFields = { UF_ORDER_KEY: 'МР-24.12-10' }
    const { deal } = await freshDealForSet(fakeDb(ORDER), 'o1')

    expect(deal).toEqual({ dealId: 205339, created: false })
    expect(calls.some(c => c.method === 'crm.deal.add')).toBe(false)
  })

  it('без номера ящика угоди не заводить', async () => {
    const { deal, error } = await freshDealForSet(fakeDb({ ...ORDER, manual_number: null }), 'o1')

    expect(deal).toBeUndefined()
    expect(error).toMatch(/номер ящика/)
    expect(calls.some(c => c.method === 'crm.deal.add')).toBe(false)
  })

  it('звичайного замовлення не чіпає', async () => {
    const { deal } = await freshDealForSet(fakeDb({ ...ORDER, deal_title: 'Замовлення з сайту' }), 'o1')

    expect(deal).toBeUndefined()
    expect(calls.length).toBe(0)
  })

  it('передзамовлення без сету теж переїжджає, з власними позиціями', async () => {
    const title = 'Передзамовлення Оксана - Великодній кошик'
    dealFields = { TITLE: title, UF_ORDER_KEY: '976660' }
    const { deal } = await freshDealForSet(fakeDb({ ...ORDER, deal_title: title }), 'o1')

    expect(deal?.created).toBe(true)
    expect(calls.some(c => c.method === 'crm.deal.productrows.get')).toBe(true)
  })
})

describe('кого 1С не бачить', () => {
  it('передзамовлення впізнається і за сетом, і за назвою', () => {
    expect(isPreorderDeal('Передзамовлення Марія - Різдвяний сет')).toBe(true)
    expect(isPreorderDeal('передзамовлення Оксана - кошик')).toBe(true)
    expect(isPreorderDeal('Замовлення з сайту №978642')).toBe(false)
  })

  it('свіжа угода потрібна лише передзамовленню з чужим ключем', () => {
    const set = 'Передзамовлення Марія - Різдвяний сет'
    expect(needsFreshDeal('BX-204449', set)).toBe(true)
    expect(needsFreshDeal('976660', set)).toBe(true)
    expect(needsFreshDeal('', set)).toBe(true)
    expect(needsFreshDeal('МР-24.12-1', set)).toBe(false)
    expect(needsFreshDeal('wc_order_abc', set)).toBe(false)
    /* Звичайне замовлення з сайту 1С бачить і так — його не чіпаємо */
    expect(needsFreshDeal('BX-204657', 'Замовлення з сайту')).toBe(false)
  })
})


describe('сторож передзамовлень', () => {
  /** Список замовлень, які вже комплектуються */
  function sweepDb(rows: Record<string, unknown>[], order: Record<string, unknown>) {
    return {
      from: () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          gte: () => q,
          not: () => q,
          limit: async () => ({ data: rows }),
          order: () => q,
          range: async (from: number) => ({ data: from === 0 ? rows : [], error: null }),
          maybeSingle: async () => ({ data: order }),
          update: () => ({ eq: async () => ({ error: null }) }),
        }
        return q
      },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any
  }

  it('переводить на свіжу угоду те, чого 1С не бачить, і лишає решту', async () => {
    dealsById = {
      301: { TITLE: 'Передзамовлення Марія - Різдвяний сет', UF_ORDER_KEY: 'BX-301' },
      302: { TITLE: 'Передзамовлення Таня - Різдвяний сет', UF_ORDER_KEY: 'МР-24.12-2' },
      303: { TITLE: 'Замовлення з сайту', UF_ORDER_KEY: 'wc_order_z' },
    }
    const rows = [
      { id: 'a', deal_title: 'Передзамовлення Марія - Різдвяний сет', bitrix_deal_id: 301, status: 'Комплектується' },
      { id: 'b', deal_title: 'Передзамовлення Таня - Різдвяний сет', bitrix_deal_id: 302, status: 'Комплектується' },
      { id: 'c', deal_title: 'Замовлення з сайту', bitrix_deal_id: 303, status: 'Спаковано' },
    ]
    const order = {
      external_id: 'BX-301', bitrix_deal_id: 301,
      deal_title: 'Передзамовлення Марія - Різдвяний сет',
      manual_number: 5, delivery_date: '2026-12-24', total: 3290, set_pieces: null,
    }

    const res = await sweepPreorderDeals(sweepDb(rows, order), 5)

    /* У роботу беремо лише передзамовлення, і переводимо лише те, що з чужим ключем */
    expect(res.checked).toBe(2)
    expect(res.needs).toBe(1)
    expect(res.moved).toBe(1)
    expect(res.errors).toEqual([])
    expect(updateDealChecked).toHaveBeenCalledWith(900001, { STAGE_ID: 'C1:PREPAYMENT_INVOICE' })
  })

  it('дивиться і на спаковані, і лишає їх спакованими', async () => {
    dealsById = { 401: { TITLE: 'Передзамовлення Ліда - Різдвяний сет', UF_ORDER_KEY: 'BX-401' } }
    const rows = [
      { id: 'a', deal_title: 'Передзамовлення Ліда - Різдвяний сет', bitrix_deal_id: 401, status: 'Спаковано' },
    ]
    const order = {
      external_id: 'BX-401', bitrix_deal_id: 401,
      deal_title: 'Передзамовлення Ліда - Різдвяний сет',
      manual_number: 7, delivery_date: '2026-12-24', total: 3290, set_pieces: null,
    }

    const res = await sweepPreorderDeals(sweepDb(rows, order), 5)

    expect(res.moved).toBe(1)
    expect(updateDealChecked).toHaveBeenCalledWith(900001, { STAGE_ID: 'C1:FINAL_INVOICE' })
  })

  it('ключі питає одним списком, а не по одній угоді', async () => {
    dealsById = {}
    const rows = Array.from({ length: 8 }, (_, i) => ({
      id: `o${i}`, deal_title: 'Передзамовлення Хтось - Різдвяний сет',
      bitrix_deal_id: 500 + i, status: 'Спаковано',
    }))
    for (const r of rows) dealsById[r.bitrix_deal_id] = { UF_ORDER_KEY: 'МР-24.12-1' }

    const res = await sweepPreorderDeals(sweepDb(rows, {}), 5)

    expect(res.checked).toBe(8)
    expect(res.needs).toBe(0)
    expect(calls.filter(c => c.method === 'crm.deal.list')).toHaveLength(1)
    expect(calls.some(c => c.method === 'crm.deal.get')).toBe(false)
  })

  it('бере всі замовлення дня, а не першу сторінку', () => {
    const src = readFileSync('lib/set-fresh-deal.ts', 'utf8')
    expect(src).toContain('fetchAllRows')
    expect(src).not.toContain('.limit(100)')
  })

  it('сторож бере обидва робочі статуси', () => {
    const src = readFileSync('lib/set-fresh-deal.ts', 'utf8')
    expect(src).toContain(".in('status', ['Комплектується', 'Спаковано'])")
  })
})

describe('загашена угода переїзду', () => {
  it('синхронізація з неї замовлення не заводить', () => {
    const src = readFileSync('lib/bitrix-sync.ts', 'utf8')
    expect(src).toContain("ourKey?.endsWith('-stara')")
    /* Перевірка стоїть до того, як угода стає замовленням */
    expect(src.indexOf("ourKey?.endsWith('-stara')"))
      .toBeLessThan(src.indexOf('if (existing) {'))
  })
})
