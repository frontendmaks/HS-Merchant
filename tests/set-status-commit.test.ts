import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  freshDealForSet: vi.fn(),
  updateDealChecked: vi.fn(async () => {}),
  drainOrderEffects: vi.fn(async () => {}),
  rpc: vi.fn(async () => ({ data: true, error: null })),
}))

vi.mock('next/server', async orig => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => { void fn() },
}))
vi.mock('@/lib/set-fresh-deal', async orig => ({
  ...(await orig<typeof import('@/lib/set-fresh-deal')>()),
  freshDealForSet: mocks.freshDealForSet,
}))
vi.mock('@/lib/bitrix-deal', () => ({
  updateDealChecked: mocks.updateDealChecked,
  FIELD: { boxNumber: 'UF_CRM_1607510002583', orderKey: 'UF_ORDER_KEY' },
}))
vi.mock('@/lib/order-effects', () => ({ drainOrderEffects: mocks.drainOrderEffects }))
vi.mock('@/lib/job-lease', () => ({ acquireLease: async () => async () => {} }))

/** Мітка часу, яку замовлення має після переїзду на свіжу угоду */
let stamp = 'T1'

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q: any = {
        select: () => q,
        eq: () => q,
        single: async () => ({
          data: {
            status: 'ПЕРЕДЗАМОВЛЕННЯ', platform: 'site', external_id: 'BX-100',
            bitrix_deal_id: 100, updated_at: stamp, manual_number: 1,
            delivery_date: '2026-12-24', customer_name: 'Михайло',
            deal_title: 'Передзамовлення Михайло - Різдвяний сет',
            ttn: null, cancel_reason: null, is_paid: false,
          },
          error: null,
        }),
        maybeSingle: async () => ({ data: { updated_at: stamp }, error: null }),
        update: () => ({ eq: async () => ({ error: null }) }),
      }
      return q
    },
    rpc: mocks.rpc,
  }),
}))

import { changeOrderStatus } from '@/lib/order-status-change'

beforeEach(() => {
  vi.clearAllMocks()
  stamp = 'T1'
  mocks.rpc.mockResolvedValue({ data: true, error: null })
  mocks.freshDealForSet.mockImplementation(async () => {
    /* переїзд на свіжу угоду — це правка замовлення, мітка часу зрушується */
    stamp = 'T2'
    return { deal: { dealId: 200, created: true } }
  })
})

const move = () => changeOrderStatus({
  id: 'o1', status: 'Комплектується', platform: 'site',
  external_id: 'BX-100', actor: { id: 'u1', name: 'оператор' },
})

describe('сет на комплектацію', () => {
  it('стадію пише вже свіжій угоді', async () => {
    await move()
    expect(mocks.updateDealChecked).toHaveBeenCalledWith(200, { STAGE_ID: 'C1:PREPAYMENT_INVOICE' })
  })

  it('статус зберігається, хоч переїзд і зрушив мітку часу', async () => {
    const res = await move()

    expect(await res.json()).toEqual({ success: true })
    expect(mocks.rpc).toHaveBeenCalledWith('merchant_commit_status', expect.objectContaining({
      p_expected_at: 'T2', p_status: 'Комплектується',
    }))
    expect(mocks.drainOrderEffects).toHaveBeenCalled()
  })

  it('без переїзду звіряється зі старою міткою', async () => {
    mocks.freshDealForSet.mockResolvedValue({ deal: { dealId: 100, created: false } })
    await move()
    expect(mocks.rpc).toHaveBeenCalledWith('merchant_commit_status', expect.objectContaining({
      p_expected_at: 'T1',
    }))
  })
})
