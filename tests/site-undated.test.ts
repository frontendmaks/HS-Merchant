import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Замовлення, яке не належить дню, не має зникати зі списку.
 *
 * Двічі поспіль те саме: спершу новопоштівські лежали невидимі, бо день
 * у них порожній; потім — курʼєрські, яким Бітрікс дати не дав. Обидва
 * рази знайти їх можна було лише пошуком, бо пошук дивиться за місяць.
 */
const page = readFileSync('app/orders/site/page.tsx', 'utf8')
const deal = readFileSync('lib/bitrix-deal.ts', 'utf8')

describe('замовлення поза днем', () => {
  it('позаденна черга бере і безденні, і Нову Пошту', () => {
    const at = page.indexOf('.gte(\'order_date\', npHorizon)')
    const query = page.slice(at - 600, at)
    expect(query).toContain('.or(\'delivery_date.is.null,shipping.eq.np\')')
    expect(query).not.toContain('.eq(\'shipping\', \'np\')')
  })

  it('Нова Пошта стоїть у своїй вкладці й з датою, і без', () => {
    const tab = page.slice(page.indexOf("key: 'np'"), page.indexOf("key: 'done'"))
    expect(tab).toContain('isNp(o)')
    expect(tab).not.toContain('!o.delivery_date')
  })

  it('стадії дня Нову Пошту не беруть', () => {
    for (const key of ['new', 'checked', 'problem', 'preorder', 'picking']) {
      const from = page.indexOf(`key: '${key}'`)
      expect(page.slice(from, from + 200)).toContain('!isNp(o)')
    }
  })

  it('«Усі» бере безденні, але не чужий день', () => {
    const at = page.indexOf('const strayDay')
    expect(at).toBeGreaterThan(0)
    const rule = page.slice(at, at + 400)
    /* Чужий день — лише той, що має дату і в день на екрані не потрапив */
    expect(rule).toContain("!seenIds.has(o.id) && o.delivery_date")
    expect(rule).toContain("f.key !== 'all' || !strayDay.has(o.id)")
  })

  it('своя вкладка Нової Пошти чужого дня не втрачає', () => {
    const at = page.indexOf('const fits =')
    const rule = page.slice(at, at + 200)
    /* Відсіюємо тільки в «Усіх»: у «np» і «fast» усе лишається */
    expect(rule).not.toContain("f.key === 'np'")
    expect(rule).toContain("f.key !== 'all'")
  })

  it('правка не перетворює Нову Пошту на кур\'єра в Бітріксі', () => {
    expect(deal).toContain("order.shipping === 'np' ? SHIPPING_NP : SHIPPING_DELIVERY")
  })
})
