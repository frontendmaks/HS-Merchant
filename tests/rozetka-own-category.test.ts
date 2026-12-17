import { describe, expect, it } from 'vitest'
import { buildItem, type RozetkaItemContext } from '@/lib/rozetka-items'

const ctx = {
  categoryIds: { 'Ковбаси': '100500' },
  producerIds: {},
  categoryAttrs: {},
  pricing: { feedCategory: null, byId: new Map(), bitrixPrices: new Map() },
  promos: [],
} as unknown as RozetkaItemContext

const product = {
  id: 'p1', external_id: '12345', name: 'Еко сумка', category_name: 'Товари для дому',
  price: 38, stock: 5, status: 'active', attributes: { 'Одиниця': 'шт' },
  images: ['https://example.com/eco.jpg'], description: 'Сумка',
}

/**
 * Еко-сумка, фольга й вологі серветки лежать в одній нашій категорії
 * «Товари для дому», а в Rozetka — у трьох різних гілках. Виняток біля
 * товару XML-фід розумів давно, вивантаження по API — ні, і ці чотири
 * позиції щогодини поверталися з «категорію не зіставлено».
 */
describe('категорія Rozetka поруч із товаром', () => {
  it('виняток біля товару перемагає відсутнє зіставлення групи', () => {
    const built = buildItem({ product, custom_params: { _rz_category: '4653192' } }, ctx)
    expect('item' in built && built.item.categoryId).toBe(4653192)
  })

  it('без винятку незіставлена категорія лишається помилкою', () => {
    const built = buildItem({ product, custom_params: {} }, ctx)
    expect('error' in built && built.error).toContain('не зіставлено з Rozetka')
  })

  it('виняток перемагає й задане зіставлення групи', () => {
    const sausage = { ...product, category_name: 'Ковбаси' }
    const built = buildItem({ product: sausage, custom_params: { _rz_category: '777' } }, ctx)
    expect('item' in built && built.item.categoryId).toBe(777)
  })
})
