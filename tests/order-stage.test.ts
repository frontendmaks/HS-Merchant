import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  STAGES, STAGE_LABEL, OPEN_STAGES, isStage,
  CANCELED_STATUSES, DELIVERED_STATUSES, RETURNED_STATUSES,
  SHIPPING_STAGE_STATUSES, NEW_STAGE_STATUSES,
  NP_DELIVERED_CODES, NP_RETURNED_CODES, NP_SHIPPING_CODES, NP_FINAL_CODES,
} from '@/lib/order-stage'
import { crossedThreshold, BALANCE_THRESHOLDS } from '@/lib/marketplace-balance'

/**
 * Стадію рахує база — колонка orders.stage. Переліки статусів і кодів
 * живуть двічі: у міграції, бо порахувати їх має SQL, і в lib/order-stage.ts,
 * бо підписати стадію має інтерфейс. Розійтись вони не мають права: саме
 * розбіжність між словом майданчика й тим, де посилка насправді, й зробила
 * «В процесі» з уже отриманих замовлень.
 */
const migration = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261209090000_delivery_stage_and_np_tracking.sql'),
  'utf8',
)
/** Рядок генерованої колонки, без коментарів — щоб приклад у поясненні не зарахувався за правило */
const stageSql = migration
  .slice(migration.indexOf('add column stage'), migration.indexOf(') stored;'))
  .split('\n').filter(l => !l.trim().startsWith('--') && !l.trim().startsWith('/*') && !l.trim().startsWith('*'))
  .join('\n')

describe('стадія замовлення', () => {
  it('у міграції ті самі статуси, що й у коді', () => {
    for (const status of [
      ...CANCELED_STATUSES, ...DELIVERED_STATUSES, ...RETURNED_STATUSES,
      ...SHIPPING_STAGE_STATUSES, ...NEW_STAGE_STATUSES,
    ]) {
      expect(stageSql, `статус «${status}» загубився в міграції`).toContain(`'${status}'`)
    }
  })

  it('у міграції ті самі коди Нової Пошти, що й у коді', () => {
    const codesIn = (marker: string) => {
      const line = stageSql.slice(stageSql.indexOf(marker))
      const open = line.indexOf('(')
      return line.slice(open + 1, line.indexOf(')')).split(',').map(n => Number(n.trim()))
    }
    expect(codesIn("np_status_code in (9")).toEqual(NP_DELIVERED_CODES)
    expect(codesIn("np_status_code in (102")).toEqual(NP_RETURNED_CODES)
    expect(codesIn("np_status_code in (4")).toEqual(NP_SHIPPING_CODES)
  })

  it('кінцеві коди — це отримані, повернені й видалені', () => {
    expect(NP_FINAL_CODES).toEqual([...NP_DELIVERED_CODES, ...NP_RETURNED_CODES, 2])
    // «Номер не знайдено» кінцевим не є: накладну ще можуть створити
    expect(NP_FINAL_CODES).not.toContain(3)
  })

  it('усі стадії мають підпис, і в роботі — лише незавершені', () => {
    for (const s of STAGES) expect(STAGE_LABEL[s]).toBeTruthy()
    expect(OPEN_STAGES).toEqual(['new', 'processing'])
    expect(isStage('shipping')).toBe(true)
    expect(isStage('other')).toBe(false)
  })

  it('кожна стадія має свою гілку в SQL', () => {
    for (const s of STAGES) expect(stageSql).toContain(`'${s}'`)
  })
})

describe('пороги балансу', () => {
  it('називає найнижчий пробитий поріг', () => {
    expect(crossedThreshold(1500)).toBe(null)
    expect(crossedThreshold(1000)).toBe(null)   // рівно поріг — ще не менше
    expect(crossedThreshold(999)).toBe(1000)
    expect(crossedThreshold(500)).toBe(1000)
    expect(crossedThreshold(499)).toBe(500)
    expect(crossedThreshold(-10)).toBe(500)
    expect(crossedThreshold(null)).toBe(null)
  })

  it('пороги йдуть від більшого до меншого', () => {
    expect([...BALANCE_THRESHOLDS]).toEqual([1000, 500])
  })
})
