import { describe, it, expect } from 'vitest'
import { withOurSlot } from '@/lib/trello-cards'

const NAME = '№71  Період 17:00 - 20:00 м.Львів, вулиця Городоцька, 100 Клієнт: Ірина'
const DESC = [
  'Дата доставки **03.12.2026**',
  'Період доставки **11:00 - 14:00**',
  'Адреса доставки **Сигнівка, 13**',
].join('\n')

describe('період у картці', () => {
  it('у назві стає тим, що в замовленні', () => {
    expect(withOurSlot(NAME, '18:00-20:00'))
      .toBe('№71  Період 18:00-20:00 м.Львів, вулиця Городоцька, 100 Клієнт: Ірина')
  })

  it('в описі теж — разом із зірочками навколо', () => {
    expect(withOurSlot(DESC, '18:00-20:00'))
      .toContain('Період доставки **18:00-20:00**')
  })

  it('дати не чіпає', () => {
    expect(withOurSlot(DESC, '18:00-20:00')).toContain('Дата доставки **03.12.2026**')
  })

  it('без періоду в замовленні картка лишається як була', () => {
    expect(withOurSlot(NAME, null)).toBe(NAME)
    expect(withOurSlot(DESC, '')).toBe(DESC)
  })

  it('картку без години не вигадує', () => {
    const plain = '№5 Сигнівка, 13 Клієнт: Ірина'
    expect(withOurSlot(plain, '18:00-20:00')).toBe(plain)
  })
})
