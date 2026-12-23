import { describe, it, expect } from 'vitest'
import { setAwaitingCall } from '@/lib/order-sets'

describe('заявка на сет у черзі обдзвону', () => {
  it('нова заявка з сайту чекає дзвінка', () => {
    expect(setAwaitingCall({ status: 'ПЕРЕДЗАМОВЛЕННЯ', manual_number: null })).toBe(true)
  })

  it('сет із номером ящика назад у чергу не вертається', () => {
    expect(setAwaitingCall({ status: 'ПЕРЕДЗАМОВЛЕННЯ', manual_number: 7 })).toBe(false)
  })

  it('сет у роботі в чергу не потрапляє, навіть без номера', () => {
    for (const status of ['Комплектується', 'Спаковано', 'В дорозі', 'Виконано']) {
      expect(setAwaitingCall({ status, manual_number: null })).toBe(false)
    }
  })
})
