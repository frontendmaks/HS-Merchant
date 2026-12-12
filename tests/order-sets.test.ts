import { describe, expect, it } from 'vitest'
import { setAmount, setPieces, setProductOf } from '@/lib/order-sets'

const rizdvo = (total: number | null) => ({
  deal_title: 'Передзамовлення Анна - Різдвяний сет',
  total,
})

describe('сети з сайту: кількість і сума', () => {
  it('порожня сума угоди — це все одно один сет за прайсом', () => {
    // Бітрікс лишає поле суми нулем, бо позицій в угоді немає
    expect(setPieces(rizdvo(0))).toBe(1)
    expect(setAmount(rizdvo(0))).toBe(3290)
    expect(setPieces(rizdvo(null))).toBe(1)
    expect(setAmount(rizdvo(null))).toBe(3290)
  })

  it('коли менеджер проставив суму — рахуємо по ній', () => {
    expect(setPieces(rizdvo(3290))).toBe(1)
    expect(setAmount(rizdvo(3290))).toBe(3290)
    expect(setPieces(rizdvo(6580))).toBe(2)
    expect(setAmount(rizdvo(6580))).toBe(6580)
  })

  it('доплата руками не ламає кількість і не зникає з суми', () => {
    expect(setPieces(rizdvo(3540))).toBe(1)   // сет + пакування 250 ₴
    expect(setAmount(rizdvo(3540))).toBe(3540)
  })

  it('занижену суму в угоді підтягуємо до прайсу', () => {
    expect(setAmount(rizdvo(100))).toBe(3290)
  })

  it('новорічний сет має власний прайс', () => {
    const o = { deal_title: 'Передзамовлення Олег - Новорічний сет', total: 0 }
    expect(setProductOf(o.deal_title)).toBe('Новорічний сет')
    expect(setAmount(o)).toBe(4290)
  })

  it('не сет — сума лишається такою, як у замовленні', () => {
    expect(setAmount({ deal_title: 'Угода #204064', total: 1201.64 })).toBe(1201.64)
    expect(setAmount({ deal_title: null, total: null })).toBe(0)
  })
})
