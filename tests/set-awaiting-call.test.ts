import { describe, it, expect } from 'vitest'
import { setAwaitingCall, setConfirmed, setDeclined, setToCall } from '@/lib/order-sets'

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

describe('вкладки обдзвону ділять заявки без перетину', () => {
  const o = (p: Partial<Parameters<typeof setConfirmed>[0] & {
    manual_number: number | null
  }>) => ({ call_status: null, status: 'ПЕРЕДЗАМОВЛЕННЯ', manual_number: null, ...p })

  const SAMPLE = [
    o({}),                                                   // ще не дзвонили
    o({ call_status: 'no_answer' }),                         // не додзвонились
    o({ call_status: 'confirmed', status: 'Виконано' }),     // підтверджено
    o({ call_status: 'confirmed', status: 'Скасовано' }),    // підтвердили й скасували
    o({ call_status: 'declined', status: 'Скасовано' }),     // відмова
    o({ call_status: null, status: 'Скасовано' }),           // скасовано без дзвінка
  ]

  it('кожна заявка лежить рівно в одній вкладці', () => {
    for (const row of SAMPLE) {
      const hits = [setToCall(row), setConfirmed(row), setDeclined(row)].filter(Boolean)
      expect(hits, JSON.stringify(row)).toHaveLength(1)
    }
  })

  it('підтверджена і скасована рахується скасованою', () => {
    const row = o({ call_status: 'confirmed', status: 'Скасовано' })
    expect(setConfirmed(row)).toBe(false)
    expect(setDeclined(row)).toBe(true)
  })

  it('сума вкладок дорівнює кількості заявок', () => {
    const n = (f: (r: typeof SAMPLE[number]) => boolean) => SAMPLE.filter(f).length
    expect(n(setToCall) + n(setConfirmed) + n(setDeclined)).toBe(SAMPLE.length)
  })
})
