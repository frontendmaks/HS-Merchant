import { describe, expect, it } from 'vitest'
import { shippingOf, npFromAddress } from '@/lib/order-shipping'

/**
 * Посилка лишається посилкою, навіть коли поле угоди мовчить.
 *
 * Телефонне замовлення на відділення в Овручі (МР-09.12-29) стояло в
 * «Комплектується» 9 грудня поруч із ящиками кур'єра — бо спосіб
 * доставки визначало лише поле угоди, а його ніхто не заповнював.
 */
describe('Нова Пошта за адресою', () => {
  it('назване ім\'я перевізника важить більше за поле', () => {
    expect(shippingOf('courier', 'НП м.Самбір вул.Шевченка 25/5 відділення #3')).toBe('np')
    expect(shippingOf('courier', 'Відділення Нова Пошта: Кур\'єр Адреса Київ, Щусєва 44')).toBe('np')
    expect(shippingOf('courier', 'Поштомат "Нова Пошта" №5227 Адреса Дніпро')).toBe('np')
  })

  it('саме лише відділення заповнює порожнє поле, але не сперечається', () => {
    expect(shippingOf(null, 'м.Овруч, Овруч, Відділення №1: вул. І. Богуна, 8-а')).toBe('np')
    expect(shippingOf('courier', 'м.Овруч, Овруч, Відділення №1: вул. І. Богуна, 8-а')).toBe('courier')
  })

  it('звичайна адреса лишається кур\'єрською', () => {
    expect(shippingOf(null, 'м.Львів, вул. Наукова 2, кв. 15')).toBeNull()
    expect(shippingOf('courier', 'Винники, вулиця Мирослава Січинського, 12')).toBe('courier')
    expect(npFromAddress('вул. Шевченка, 1').np).toBe(false)
    /* «напроти відділення банку» — не Нова Пошта */
    expect(npFromAddress('вул. Шевченка, 1, напроти відділення банку').np).toBe(false)
  })

  it('порожня адреса нічого не вирішує', () => {
    expect(shippingOf(null, null)).toBeNull()
    expect(shippingOf('np', '')).toBe('np')
  })
})

import { readFileSync } from 'node:fs'

describe('де це правило працює', () => {
  it('синхронізація читає адресу, коли поле угоди мовчить', () => {
    const sync = readFileSync('lib/bitrix-sync.ts', 'utf8')
    expect(sync).toContain('shipping: shippingOf(')
  })

  it('телефонне замовлення теж може бути на відділення', () => {
    const manual = readFileSync('app/api/orders/manual/route.ts', 'utf8')
    expect(manual).toContain('shipping: shippingOf(null, address)')
  })

  it('виправлена адреса одразу переводить замовлення у вкладку', () => {
    const patch = readFileSync('app/api/orders/[id]/site/route.ts', 'utf8')
    expect(patch).toContain('const kind = shippingOf(order.shipping as string | null, address)')
  })

  it('перенесення на інший день несе спосіб доставки з собою', () => {
    const relocate = readFileSync('lib/order-relocate.ts', 'utf8')
    // І в новий рядок Мерчанта, і в нову угоду — інакше посилка випаде
    // з вкладки «Нова Пошта» і стане в чергу дня як кур'єрська
    expect(relocate).toContain('shipping: kind')
    expect(relocate).toContain('[FIELD.shipping]: kind === \'np\' ? SHIPPING_NP : SHIPPING_DELIVERY')
  })

  it('адреса перенесеного замовлення впізнається навіть без поля угоди', () => {
    // Замовлення №2 на 17 грудня: відділення в Чернівцях, поле порожнє
    expect(shippingOf(null, 'м.Чернівці вул. Руська 248 - О  Відділення 1')).toBe('np')
  })
})
