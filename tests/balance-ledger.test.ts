import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { crossedThreshold, BALANCE_THRESHOLDS } from '@/lib/marketplace-balance'

/**
 * Реєстр резерву живе в базі, тож перевіряємо саме той SQL, який туди
 * поїхав: правила «доставлене — списано, скасоване — повернуто» мають
 * лишатись у ньому, скільки б разів файл не переписували.
 */
const sql = readFileSync('supabase/migrations/20261210090000_balance_ledger.sql', 'utf8')
  .split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n')

describe('реєстр резерву', () => {
  it('доставлене списує, скасоване й повернене вертає, решта тримає', () => {
    expect(sql).toContain("when o.stage = 'delivered' then 'charge'")
    expect(sql).toContain("when o.stage in ('canceled', 'returned') then 'release'")
    expect(sql).toContain("else 'hold'")
  })

  it('дата списання береться із замовлення, а не з моменту запуску', () => {
    expect(sql).toContain('coalesce(o.np_delivered_at, o.updated_at, o.created_at)')
    expect(sql).not.toMatch(/then\s+now\(\)\s*\n\s*end/)
  })

  it('рахує лише маркетплейси — замовлення сайту комісії майданчику не несуть', () => {
    expect(sql).toContain("o.platform in ('rozetka', 'prom', 'maudau')")
  })

  it('утримане рахується без огляду на дату, списане — лише після неї', () => {
    expect(sql).toContain("filter (where l.kind = 'hold')")
    expect(sql).toContain("filter (where l.kind = 'charge' and l.settled_at >= s.since)")
  })
})

describe('пороги', () => {
  it('беруть найнижчий пробитий', () => {
    expect(crossedThreshold(1200)).toBe(null)
    expect(crossedThreshold(999)).toBe(BALANCE_THRESHOLDS[0])
    expect(crossedThreshold(-250)).toBe(BALANCE_THRESHOLDS[1])
  })
})
