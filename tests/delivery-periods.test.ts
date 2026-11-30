/**
 * Періоди по складах.
 *
 * Гуртівня возить до двадцятої й останнє вікно починає о вісімнадцятій,
 * коли в решти воно вже годину триває. Спільний прийом о 18:00 обрізав
 * її покупця рівно на початку цього вікна.
 */
import { describe, it, expect } from 'vitest'
import {
  acceptUntilFor, slotLabelFor, effectivePeriods, minutesOf,
  DEFAULT_ACCEPT_UNTIL, type DeliveryPeriods,
} from '@/lib/delivery-periods'
import type { ShopHours } from '@/lib/shop-hours'
import { deliveryDayFor } from '@/lib/delivery-day'

const HOURS: ShopHours = {
  'гуртівня онлайн': { '26': '11:00-14:00', '27': '14:00-18:00', '345': '18:00-20:00' },
  'ас 2 онлайн': { '26': '11:00-14:00', '27': '14:00-17:00', '345': '17:00-20:00' },
}

const PERIODS: DeliveryPeriods = {
  'гуртівня онлайн': { acceptUntil: '19:00' },
}

describe('час прийому', () => {
  it('у Гуртівні свій', () => {
    expect(acceptUntilFor(PERIODS, 'Гуртівня онлайн')).toBe(19 * 60)
  })

  it('у решти — загальний', () => {
    expect(acceptUntilFor(PERIODS, 'АС 2 онлайн')).toBe(18 * 60)
    expect(acceptUntilFor(PERIODS, null)).toBe(18 * 60)
  })

  it('назва складу з іншим регістром і пробілами — той самий склад', () => {
    expect(acceptUntilFor(PERIODS, '  Гуртівня   Онлайн ')).toBe(19 * 60)
  })

  it('негідний час мовчки падає на замовчування, а не на NaN', () => {
    expect(acceptUntilFor({ 'х': { acceptUntil: 'опівночі' } }, 'х')).toBe(18 * 60)
    expect(minutesOf('25:00')).toBeNull()
    expect(minutesOf('18:60')).toBeNull()
    expect(minutesOf(DEFAULT_ACCEPT_UNTIL)).toBe(1080)
  })
})

describe('день доставки з урахуванням складу', () => {
  const cutoff = (w: string) => acceptUntilFor(PERIODS, w)

  it('о 18:30 Гуртівня ще везе сьогодні, а АС 2 — ні', () => {
    const made = '2026-12-01T18:30:00+02:00'
    expect(deliveryDayFor(made, '2026-12-01', cutoff('Гуртівня онлайн')).date)
      .toBe('2026-12-01')
    expect(deliveryDayFor(made, '2026-12-01', cutoff('АС 2 онлайн')).date)
      .toBe('2026-12-02')
  })

  it('о 19:00 і Гуртівня вже не встигає', () => {
    const day = deliveryDayFor('2026-12-01T19:00:00+02:00', '2026-12-01', cutoff('Гуртівня онлайн'))
    expect(day.date).toBe('2026-12-02')
    expect(day.fixed).toBe(true)
  })

  it('хвилини рахуються, а не лише година', () => {
    expect(deliveryDayFor('2026-12-01T18:59:00+02:00', '2026-12-01', 19 * 60).fixed)
      .toBe(false)
  })
})

describe('вікна доставки', () => {
  it('беремо з сайту, коли своєї правки немає', () => {
    expect(slotLabelFor({}, HOURS, 'Гуртівня онлайн', '345')).toBe('18:00-20:00')
    expect(slotLabelFor({}, HOURS, 'АС 2 онлайн', '345')).toBe('17:00-20:00')
  })

  it('ручна правка старша за сайт', () => {
    const own: DeliveryPeriods = { 'гуртівня онлайн': { slots: { '345': '18:30 — 21:00' } } }
    expect(slotLabelFor(own, HOURS, 'Гуртівня онлайн', '345')).toBe('18:30-21:00')
  })

  it('невідомий склад або порожній період — мовчимо, хай питають Бітрікс', () => {
    expect(slotLabelFor({}, HOURS, 'Склад-Магазин', '345')).toBeNull()
    expect(slotLabelFor({}, HOURS, 'Гуртівня онлайн', '0')).toBeNull()
    expect(slotLabelFor({}, HOURS, null, '345')).toBeNull()
  })
})

describe('що показати на екрані', () => {
  it('видно, де правка людини, а де сайт', () => {
    const rows = effectivePeriods(HOURS, PERIODS)
    const hurt = rows.find(r => r.warehouse === 'гуртівня онлайн')!
    expect(hurt.acceptUntil).toBe('19:00')
    expect(hurt.acceptManual).toBe(true)
    expect(hurt.slots.every(s => !s.manual)).toBe(true)

    const as2 = rows.find(r => r.warehouse === 'ас 2 онлайн')!
    expect(as2.acceptUntil).toBe(DEFAULT_ACCEPT_UNTIL)
    expect(as2.acceptManual).toBe(false)
  })

  it('склад, який є лише в правках, теж показуємо', () => {
    const rows = effectivePeriods({}, { 'новий склад': { acceptUntil: '20:00' } })
    expect(rows).toHaveLength(1)
    expect(rows[0].acceptUntil).toBe('20:00')
  })
})
