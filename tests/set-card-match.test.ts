import { beforeEach, expect, it, vi } from 'vitest'

/*
 * Картка сету й після комплектації лишається зчепленою.
 *
 * День у картці — заглушка форми сайту, справжній домовляють у розмові.
 * Доки сет чіплявся лише як передзамовлення, картка відпадала тієї ж
 * миті, коли замовлення ставало на комплектацію.
 */
const mocks = vi.hoisted(() => ({
  updateCard: vi.fn(async () => ({})),
  listCards: vi.fn(async () => [] as unknown[]),
  boardLists: vi.fn(async () => [] as unknown[]),
}))

vi.mock('@/lib/trello', () => ({
  trelloConfigured: () => true,
  updateCard: mocks.updateCard,
  listCards: mocks.listCards,
  boardLists: mocks.boardLists,
}))
vi.mock('@/lib/settings', () => ({
  getSetting: async (_s: unknown, key: string) =>
    key === 'trello_enrich' ? true
      : key === 'trello_new_list' ? 'new'
        : key === 'trello_board' ? 'board' : null,
}))

import { enrichNewCards } from '@/lib/trello-cards'

const ORDER = {
  id: 'o1', platform: 'site', manual_number: 5, trello_card_id: null,
  delivery_date: '2026-12-23', delivery_slot: '18:00-20:00',
  address: 'Львів, вул. Полтави 34', customer_name: 'Тетяна',
  customer_phone: '380670000000', warehouse: 'Гуртівня онлайн',
  share_token: 'tok', status: 'Комплектується', duplicate_of: null,
  customer_comment: null, deal_title: 'Передзамовлення Тетяна - Різдвяний сет',
}

const CARD = {
  id: 'c1', idList: 'new', pos: 1, shortUrl: 'u',
  name: '№5 **NEW** Передзамовлення  Період 18:00-20:00',
  desc: 'Дата доставки 17.12.2026\nТелефони: 0670000000',
}

function db(order: Record<string, unknown>) {
  // Три запити поспіль: наші, без дня, маркетплейсні. Замовлення живе в першому
  let asked = 0
  return { from: () => {
    const rows = asked++ === 0 ? [order] : []
    const q = {
      select: () => q, in: () => q, gte: () => q, lte: () => q, is: () => q,
      update: () => q, eq: () => q,
      then: (res: (v: unknown) => unknown) => res({ data: rows, error: null }),
    }
    return q
  } } as unknown as Parameters<typeof enrichNewCards>[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listCards.mockResolvedValue([CARD])
  mocks.boardLists.mockResolvedValue([{ id: 'pick', name: 'Гуртівня Комплектується' }])
})

it('сет на комплектації лишається зчепленим з карткою, хоч день у ній інший', async () => {
  const res = await enrichNewCards(db(ORDER))
  expect(res.unmatched).toEqual([])
  // розбіжність дня не ховаємо — вона лишається в картці на видноті
  expect(res.problems[0].issues.join(' | '))
    .toContain('дата в картці 2026-12-17, у замовленні 2026-12-23')
  // бланк дописано в картку
  expect(mocks.updateCard).toHaveBeenCalledWith('c1',
    expect.objectContaining({ desc: expect.stringContaining('zamovlennya/tok') }))
})

it('звичайне замовлення з чужим днем картки лишається нічиїм', async () => {
  const res = await enrichNewCards(db({ ...ORDER, deal_title: 'Замовлення з сайту' }))
  expect(res.unmatched.length).toBe(1)
})
