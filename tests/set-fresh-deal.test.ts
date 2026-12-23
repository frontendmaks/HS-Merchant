import { describe, it, expect, vi, beforeEach } from 'vitest'

const calls: { method: string; params: Record<string, unknown> }[] = []
let dealFields: Record<string, unknown> = {}

vi.mock('@/lib/bitrix', () => ({
  bitrix: vi.fn(async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })
    if (method === 'crm.deal.get') return dealFields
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

import { freshDealForSet, manualKey } from '@/lib/set-fresh-deal'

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
})
