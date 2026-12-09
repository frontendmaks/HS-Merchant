import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Замовлення без дня не має зникати зі списку.
 *
 * Двічі поспіль те саме: спершу новопоштівські лежали невидимі, бо день
 * у них порожній; потім — курʼєрські, яким Бітрікс дати не дав. Обидва
 * рази знайти їх можна було лише пошуком, бо пошук дивиться за місяць.
 */
const page = readFileSync('app/orders/site/page.tsx', 'utf8')

describe('день без дати', () => {
  it('черга без дня бере всі замовлення, не лише Нову Пошту', () => {
    const query = page.slice(page.indexOf('.gte(\'order_date\', npHorizon)') - 600,
      page.indexOf('.gte(\'order_date\', npHorizon)'))
    expect(query).toContain('.is(\'delivery_date\', null)')
    expect(query).not.toContain('.eq(\'shipping\', \'np\')')
  })

  it('«Комплектується» не питає про день', () => {
    const tab = page.slice(page.indexOf("key: 'picking'"), page.indexOf("key: 'np'"))
    expect(tab).toContain('o.status === PICKING || o.status === PACKED')
    expect(tab).not.toContain('awaitingDate')
  })

  it('решта стадій день далі питає', () => {
    expect(page).toContain('!awaitingDate(o)')
  })
})
