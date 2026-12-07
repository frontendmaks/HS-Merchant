import { describe, it, expect } from 'vitest'
import { hoursFromCityData, mergeHours, slotFromShopHours } from '@/lib/shop-hours'

/*
 * З 16 листопада Гуртівня возить інакше за решту складів: її «27» — це
 * 14:00 — 18:00, тоді як у шести інших той самий номер означає 14:00 —
 * 17:00. Номер один, вікна різні, і підпис Бітрікса знає лише одне з них.
 */
const cityData = {
  shops: [
    {
      title: 'Гуртівня онлайн',
      shop_delivery_hours: [
        { id: '26', from: '11:00', to: '14:00' },
        { id: '27', from: '14:00', to: '18:00' },
        { id: '345', from: '18:00', to: '20:00' },
      ],
    },
    {
      title: 'Санта онлайн',
      shop_delivery_hours: [
        { id: '27', from: '14:00', to: '17:00' },
        { id: '345', from: '17:00', to: '20:00' },
      ],
    },
    { title: 'Склад-Магазин', shop_delivery_hours: false as const },
  ],
}

describe('години доставки по складах', () => {
  const hours = hoursFromCityData(cityData)

  it('той самий номер у двох складів означає різні вікна', () => {
    expect(slotFromShopHours(hours, 'Гуртівня онлайн', '27')).toBe('14:00-18:00')
    expect(slotFromShopHours(hours, 'Санта онлайн', '27')).toBe('14:00-17:00')
  })

  it('вечірній період Гуртівні починається о вісімнадцятій', () => {
    expect(slotFromShopHours(hours, 'Гуртівня онлайн', '345')).toBe('18:00-20:00')
    expect(slotFromShopHours(hours, 'Санта онлайн', '345')).toBe('17:00-20:00')
  })

  it('склад без годин нічого не підказує — підпис візьме Бітрікс', () => {
    expect(slotFromShopHours(hours, 'Склад-Магазин', '27')).toBeNull()
    expect(slotFromShopHours(hours, 'МЕ ТТ Іскра', '27')).toBeNull()
  })

  it('невідомий номер періоду теж лишається Бітріксу', () => {
    expect(slotFromShopHours(hours, 'Гуртівня онлайн', '449')).toBeNull()
    expect(slotFromShopHours(hours, 'Гуртівня онлайн', '0')).toBeNull()
    expect(slotFromShopHours(hours, 'Гуртівня онлайн', null)).toBeNull()
    expect(slotFromShopHours(hours, null, '27')).toBeNull()
  })

  it('зайві пробіли й регістр у назві складу не розводять його надвоє', () => {
    expect(slotFromShopHours(hours, '  гуртівня   ОНЛАЙН ', '27')).toBe('14:00-18:00')
  })

  it('півперіоду не записуємо — це не вікно', () => {
    const half = hoursFromCityData({
      shops: [{ title: 'Склад', shop_delivery_hours: [{ id: '27', from: '14:00', to: '' }] }],
    })
    expect(slotFromShopHours(half, 'Склад', '27')).toBeNull()
  })

  it('порожня відповідь сайту не дає порожніх підписів', () => {
    expect(hoursFromCityData(null)).toEqual({})
    expect(hoursFromCityData({ shops: [] })).toEqual({})
  })
})

describe('злиття годин', () => {
  /*
   * Неділя 6 грудня: сайт показав ті самі вісім складів, але без
   * вечірнього періоду — недільного розвозу ввечері немає. Копія
   * перезаписалась, у понеділок сайт віддав заглушку замість даних —
   * і вечір зник з форми на всіх точках.
   */
  const weekday = {
    'ас 2 онлайн': { 26: '11:00-14:00', 27: '14:00-17:00', 345: '17:00-20:00' },
    'гуртівня онлайн': { 26: '11:00-14:00', 27: '14:00-18:00', 345: '18:00-20:00' },
  }

  it('вікно, про яке сайт цього разу змовчав, лишається', () => {
    const sunday = {
      'ас 2 онлайн': { 26: '11:00-14:00', 27: '14:00-17:00' },
      'гуртівня онлайн': { 26: '11:00-14:00', 27: '14:00-18:00' },
    }
    expect(mergeHours(weekday, sunday)).toEqual(weekday)
  })

  it('підпис, який сайт змінив, оновлюється', () => {
    const changed = { 'гуртівня онлайн': { 27: '14:00-19:00' } }
    expect(mergeHours(weekday, changed)['гуртівня онлайн']).toEqual({
      26: '11:00-14:00', 27: '14:00-19:00', 345: '18:00-20:00',
    })
  })

  it('новий склад і нове вікно додаються', () => {
    const more = { 'ме тт іскра': { 27: '14:00-17:00' } }
    const out = mergeHours(weekday, more)
    expect(out['ме тт іскра']).toEqual({ 27: '14:00-17:00' })
    expect(Object.keys(out)).toHaveLength(3)
  })

  it('порожня новина нічого не псує', () => {
    expect(mergeHours(weekday, {})).toEqual(weekday)
    expect(mergeHours({}, weekday)).toEqual(weekday)
  })
})
