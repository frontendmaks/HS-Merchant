import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { setProductOf } from '@/lib/order-sets'

/**
 * Перенесений сет лишається сетом.
 *
 * Сет упізнають лише за назвою угоди, а переїзд писав назву чисту —
 * «Замовлення №71 (перенесено з 2026-12-25)». Сет випадав зі своєї
 * вкладки й ставав у загальну чергу дня.
 */
const relocate = readFileSync('lib/order-relocate.ts', 'utf8')

describe('переїзд сету', () => {
  it('назва нової угоди несе назву сету', () => {
    expect(relocate).toContain('setProductOf(order.deal_title')
    const title = relocate.slice(relocate.indexOf('const title = '),
      relocate.indexOf('const fields'))
    expect(title).toContain('setName')
    expect(title).toContain('Замовлення №${reserved.number}')
  })

  it('така назва впізнається як сет', () => {
    const number = 71, setName = 'Різдвяний сет', movedFrom = '(перенесено з 2026-12-25)'
    const title = [`Замовлення №${number}`, setName ? `- ${setName}` : '', movedFrom]
      .filter(Boolean).join(' ')
    expect(setProductOf(title)).toBe('Різдвяний сет')
  })

  it('звичайне замовлення назву сету не дістає', () => {
    const title = ['Замовлення №5', '', '(перенесено)'].filter(Boolean).join(' ')
    expect(setProductOf(title)).toBeNull()
    expect(title).toBe('Замовлення №5 (перенесено)')
  })

  it('угода сету дістає ручний ключ, по якому 1С заводить нове', () => {
    expect(relocate).toContain('setName ? manualKey(toDate, reserved.number) : relocateKey')
  })

  it('новий рядок дістає назву і домовлене з розмови', () => {
    const upsert = relocate.slice(relocate.indexOf('.upsert({'),
      relocate.indexOf("onConflict: 'bitrix_deal_id'"))
    expect(upsert).toContain('deal_title: title')
    expect(upsert).toContain('call_status: order.call_status')
    expect(upsert).toContain('set_pieces: order.set_pieces')
  })
})
