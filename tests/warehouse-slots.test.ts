import { describe, it, expect } from 'vitest'
import { windowsFrom, slotsForDate, SLOTS } from '@/lib/delivery-slots'
import { labelsFor } from '@/lib/delivery-periods'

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
