import { describe, it, expect } from 'vitest'
import { windowsFrom, slotsForDate, SLOTS } from '@/lib/delivery-slots'
import { labelsFor, warehouseInPlay } from '@/lib/delivery-periods'

/** Як години лежать у налаштуваннях — ключ складу в нижньому регістрі */
const HOURS = {
  'гуртівня онлайн': { '26': '11:00-14:00', '27': '14:00-18:00', '345': '18:00-20:00' },
  'ас 2 онлайн':     { '26': '11:00-14:00', '27': '14:00-17:00', '345': '17:00-20:00' },
}

/** 1 грудня 2026, Київ: година задається зміщенням +02:00 */
const at = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00+02:00`)

describe('вікна доставки складу', () => {
  it('розбирає підписи й шикує їх за початком', () => {
    expect(windowsFrom(HOURS['гуртівня онлайн']).map(s => s.label))
      .toEqual(['11:00-14:00', '14:00-18:00', '18:00-20:00'])
  })

  it('без підписів лишається спільна трійка', () => {
    expect(windowsFrom({})).toEqual(SLOTS)
    expect(windowsFrom(null)).toEqual(SLOTS)
  })

  it('ручна правка старша за сайт', () => {
    const periods = { 'гуртівня онлайн': { slots: { '345': '18:30 - 21:00' } } }
    expect(labelsFor(HOURS, periods, 'Гуртівня Онлайн')['345']).toBe('18:30-21:00')
  })
})

describe('о 16:45 Гуртівня ще приймає вечір, решта — ні', () => {
  const gurt = windowsFrom(labelsFor(HOURS, {}, 'Гуртівня онлайн'))
  const as2 = windowsFrom(labelsFor(HOURS, {}, 'АС 2 онлайн'))

  it('гуртівняне 18:00-20:00 відкрите', () => {
    const evening = slotsForDate('2026-12-01', 20, at('16:45'), gurt)
      .find(s => s.label === '18:00-20:00')
    expect(evening?.available).toBe(true)
  })

  it('чуже 17:00-20:00 о тій самій хвилині вже закрите', () => {
    const evening = slotsForDate('2026-12-01', 20, at('16:45'), as2)
      .find(s => s.label === '17:00-20:00')
    expect(evening?.available).toBe(false)
    expect(evening?.reason).toBe('приймали до 16:40')
  })

  it('о 17:35 Гуртівня ще приймає, о 17:45 — уже ні', () => {
    const open = slotsForDate('2026-12-01', 20, at('17:35'), gurt)
    expect(open.find(s => s.label === '18:00-20:00')?.available).toBe(true)

    const shut = slotsForDate('2026-12-01', 20, at('17:45'), gurt)
    expect(shut.find(s => s.label === '18:00-20:00')?.available).toBe(false)
    expect(shut.find(s => s.label === '18:00-20:00')?.reason).toBe('приймали до 17:40')
  })

  it('денне вікно Гуртівні триває до вісімнадцятої', () => {
    const day = slotsForDate('2026-12-01', 20, at('17:35'), gurt)
      .find(s => s.label === '14:00-18:00')
    expect(day?.available).toBe(false)
    expect(day?.reason).toBe('приймали до 13:40')
  })
})

describe('час прийому зі сторінки «Періоди» діє й у формі', () => {
  const gurt = windowsFrom(labelsFor(HOURS, {}, 'Гуртівня онлайн'))

  it('після прийому на сьогодні не лишається жодного періоду', () => {
    const shut = slotsForDate('2026-12-01', 20, at('17:05'), gurt, 17 * 60)
    expect(shut.every(s => !s.available)).toBe(true)
    expect(shut[0].reason).toBe('приймали до 17:00')
  })

  it('до прийому вечірнє вікно відкрите', () => {
    const open = slotsForDate('2026-12-01', 20, at('16:55'), gurt, 17 * 60)
    expect(open.find(s => s.label === '18:00-20:00')?.available).toBe(true)
  })

  it('на завтра прийом не впливає', () => {
    const tomorrow = slotsForDate('2026-12-02', 20, at('17:05'), gurt, 17 * 60)
    expect(tomorrow.every(s => s.available)).toBe(true)
  })

  it('18:00 Гуртівні лишає її вечір до 17:40, як і доти', () => {
    const open = slotsForDate('2026-12-01', 20, at('17:35'), gurt, 18 * 60)
    expect(open.find(s => s.label === '18:00-20:00')?.available).toBe(true)
  })
})

/*
 * Склад, обраний руками, вирішує, які вікна бачить оператор.
 *
 * 21 грудня о 13:46 форма пропонувала ЦУМівське 17:00-20:00 для
 * Гуртівні й відмовляла на прийманні: «Період 17:00-20:00 уже
 * недоступний». Оформляли в обхід — на складі, який пропонує форма,
 * а тоді міняли.
 */
describe('чий склад показуємо оператору', () => {
  it('обраний руками старший за вирахуваний з адреси', () => {
    expect(warehouseInPlay({
      chosen: 'Гуртівня онлайн', pinned: true, byAddress: 'МЕ ЦУМ онлайн',
    })).toBe('Гуртівня онлайн')
  })

  it('поки людина не обрала — вирішує адреса', () => {
    expect(warehouseInPlay({
      chosen: 'МЕ ЦУМ онлайн', pinned: false, byAddress: 'Санта онлайн',
    })).toBe('Санта онлайн')
  })

  it('адреса мовчить — лишається те, що в полі', () => {
    expect(warehouseInPlay({ chosen: 'Гуртівня онлайн', byAddress: null }))
      .toBe('Гуртівня онлайн')
  })

  it('порожній вибір не вважається вибором', () => {
    expect(warehouseInPlay({ chosen: '  ', pinned: true, byAddress: 'Санта онлайн' }))
      .toBe('Санта онлайн')
    expect(warehouseInPlay({ chosen: null, pinned: true, byAddress: null })).toBe(null)
  })

  it('у вікнах обраного складу вечірнє вікно — її власне', () => {
    const wh = warehouseInPlay({
      chosen: 'Гуртівня онлайн', pinned: true, byAddress: 'АС 2 онлайн',
    })
    const windows = windowsFrom(labelsFor(HOURS, {}, wh)).map(s => s.label)
    expect(windows).toContain('18:00-20:00')
    expect(windows).not.toContain('17:00-20:00')
  })
})
