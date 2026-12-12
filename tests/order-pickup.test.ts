import { describe, expect, it } from 'vitest'
import { isPickup } from '@/lib/order-pickup'

describe('самовивіз із магазину', () => {
  it('адреса з кодом точки — це самовивіз', () => {
    expect(isPickup('м.Львів, /053_Сокільники, вул. Франка І., будинок бічна, 2')).toBe(true)
  })

  it('та сама точка без коду теж упізнається', () => {
    expect(isPickup('Сокільники, І. Франка, бічна 2')).toBe(true)
    expect(isPickup('сокільники вул.  франка  бічна 2')).toBe(true)
  })

  it('звичайна доставка в Сокільники самовивозом не стає', () => {
    expect(isPickup('м.Львів, Сокільники, вулиця Львівська, буд. № 85')).toBe(false)
    expect(isPickup('м., с. Сокільники, вул. Весняна, 12, 4-й підїзд')).toBe(false)
  })

  it('інші «бічні» вулиці — не самовивіз', () => {
    expect(isPickup('Солонка, Бічна Наварійська 5')).toBe(false)
    expect(isPickup('м.Львів, Брюховичі, вулиця Бічна Львівська, буд. № 23а')).toBe(false)
    expect(isPickup('м., Ставчани, вул. Бічна Львівська 9')).toBe(false)
  })

  it('порожня адреса нічого не ламає', () => {
    expect(isPickup(null)).toBe(false)
    expect(isPickup('')).toBe(false)
    expect(isPickup('   ')).toBe(false)
  })
})
