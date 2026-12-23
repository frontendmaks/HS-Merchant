import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  wcConfigured: vi.fn(() => true),
  wcOrderOfDeal: vi.fn(),
  wcOrderStatus: vi.fn(),
  wcSetStatus: vi.fn(),
}))
vi.mock('@/lib/wc-order', () => mocks)

import { SITE_STATUS, pushAllowed, pushStatusToSite, siteSlug, siteWrites } from '@/lib/site-status'
import { BITRIX_STAGES } from '@/lib/bitrix-stages'

interface State {
  order: Record<string, unknown> | null
  settings: Record<string, unknown>
}

function fakeDb(state: State) {
  const saved: Record<string, unknown>[] = []
  const db = {
    from: (table: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q: any = {
        select: () => q,
        eq: (_col: string, value: unknown) => {
          if (table === 'app_settings') q.key = value
          return q
        },
        maybeSingle: async () => table === 'app_settings'
          ? { data: q.key in state.settings ? { value: state.settings[q.key] } : null, error: null }
          : { data: state.order, error: null },
        insert: async () => ({ error: null }),
        update: (row: Record<string, unknown>) => {
          saved.push(row)
          return { ...q, eq: async () => ({ error: null }) }
        },
      }
      return q
    },
  }
  return { db: db as unknown as Parameters<typeof pushStatusToSite>[0], saved }
}

const ORDER = {
  id: 'o-1', platform: 'site', status: 'Спаковано', customer_phone: '380677372857',
  bitrix_deal_id: 204657, site_order_id: null, site_status: null,
  order_date: '2026-12-10', created_at: '2026-12-10T21:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.wcConfigured.mockReturnValue(true)
  mocks.wcOrderOfDeal.mockResolvedValue({ id: 978642, status: 'processing', order_key: 'wc_order_X' })
  mocks.wcOrderStatus.mockResolvedValue('processing')
  mocks.wcSetStatus.mockResolvedValue({ status: 'packed' })
})

describe('словник станів', () => {
  it('кожна стадія воронки має свій стан на сайті, крім передзамовлення', () => {
    const missing = BITRIX_STAGES.map(s => s.name).filter(n => !siteSlug(n))
    expect(missing).toEqual(['ПЕРЕДЗАМОВЛЕННЯ'])
  })

  it('знає, за якими станами сайт пише покупцеві сам', () => {
    /* Поки ці листи увімкнені в WooCommerce, перенос саме цих станів
       означає лист клієнтові — тому вони позначені */
    const writes = Object.entries(SITE_STATUS).filter(([, v]) => v.writes).map(([k]) => k)
    expect(writes.sort()).toEqual(
      ['В обробці', 'Виконано', 'Комплектується', 'Повернено'].sort())
    expect(siteWrites('Спаковано')).toBe(false)
    expect(siteWrites('В дорозі')).toBe(false)
  })
})

describe('кого переносимо', () => {
  it('вимкнено — не переносимо нікого', async () => {
    const { db } = fakeDb({ order: null, settings: { site_status_push: 'off' } })
    expect(await pushAllowed(db, '380677372857')).toBe(false)
  })

  it('перевірка — лише названі телефони, хоч із кодом країни, хоч без', async () => {
    const { db } = fakeDb({ order: null, settings: {
      site_status_push: 'test', site_status_push_phones: ['0677372857'],
    } })
    expect(await pushAllowed(db, '380677372857')).toBe(true)
    expect(await pushAllowed(db, '+38 (067) 737 28 57')).toBe(true)
    expect(await pushAllowed(db, '380961315421')).toBe(false)
    expect(await pushAllowed(db, null)).toBe(false)
  })

  it('усім — переносимо всім', async () => {
    const { db } = fakeDb({ order: null, settings: { site_status_push: 'all' } })
    expect(await pushAllowed(db, '380961315421')).toBe(true)
  })
})

describe('перенос', () => {
  const settings = { site_status_push: 'test', site_status_push_phones: ['0677372857'] }

  it('ставить стан і запам\'ятовує номер замовлення на сайті', async () => {
    const { db, saved } = fakeDb({ order: { ...ORDER }, settings })
    const res = await pushStatusToSite(db, 'o-1')

    expect(res).toEqual({ sent: 'packed' })
    expect(mocks.wcSetStatus).toHaveBeenCalledWith(978642, 'packed')
    expect(saved.some(r => r.site_order_id === 978642)).toBe(true)
    expect(saved.some(r => r.site_status === 'packed')).toBe(true)
  })

  it('чуже замовлення не чіпає', async () => {
    const { db } = fakeDb({ order: { ...ORDER, customer_phone: '380961315421' }, settings })
    const res = await pushStatusToSite(db, 'o-1')
    expect(res.sent).toBeUndefined()
    expect(mocks.wcSetStatus).not.toHaveBeenCalled()
  })

  it('передзамовлення лишає сайт як є', async () => {
    const { db } = fakeDb({ order: { ...ORDER, status: 'ПЕРЕДЗАМОВЛЕННЯ' }, settings })
    const res = await pushStatusToSite(db, 'o-1')
    expect(res.skipped).toContain('ПЕРЕДЗАМОВЛЕННЯ')
    expect(mocks.wcSetStatus).not.toHaveBeenCalled()
  })

  it('коли на сайті вже той самий стан — не пише вдруге', async () => {
    mocks.wcOrderStatus.mockResolvedValue('packed')
    const { db } = fakeDb({ order: { ...ORDER, site_order_id: 978642 }, settings })
    const res = await pushStatusToSite(db, 'o-1')
    expect(res.skipped).toBe('на сайті вже цей стан')
    expect(mocks.wcSetStatus).not.toHaveBeenCalled()
  })

  it('телефонне замовлення на сайті не шукає', async () => {
    const { db } = fakeDb({ order: { ...ORDER, platform: 'manual' }, settings })
    expect(await pushStatusToSite(db, 'o-1')).toEqual({ skipped: 'не з сайту' })
  })
})
