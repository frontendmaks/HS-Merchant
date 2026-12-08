import { NextResponse } from 'next/server'
import { unstable_cache } from 'next/cache'
import { createServiceClient } from '@/lib/supabase/service'
import { currentUserId } from '@/lib/session'
import { NEW_STATUSES, PROCESSING_STATUSES } from '@/lib/order-statuses'
import { MARKETPLACE_PLATFORMS, SITE_PLATFORMS } from '@/lib/order-source'
import { SET_PRODUCTS } from '@/lib/order-sets'

/**
 * Числа біля пунктів меню.
 *
 * Кожне належить своїй вкладці: маркетплейсні статуси — «Маркетплейсам»,
 * черга дня — «Сайту», обдзвін — «Сетам». Поки число було одне на всі
 * «Замовлення», воно рахувало і те, і те (статус «Комплектується» зветься
 * однаково в Rozetka й на складі) — і не казало, куди йти.
 */

interface Counts {
  requests: { new: number; inProgress: number }
  marketplace: { new: number; processing: number }
  site: { queue: number; attention: number }
  sets: { todo: number }
  chats: { unread: number }
}

// The identity is part of the cache key; personal request counts never leak.
const counts = unstable_cache(async (userId: string, horizon: string) => {
  const { data, error } = await createServiceClient().rpc('merchant_nav_counts_v2', {
    p_user_id: userId,
    p_new: NEW_STATUSES,
    p_processing: PROCESSING_STATUSES,
    p_market_platforms: [...MARKETPLACE_PLATFORMS],
    p_site_platforms: [...SITE_PLATFORMS],
    p_horizon: horizon,
    p_sets: [...SET_PRODUCTS],
  })
  if (error) throw error
  return data as unknown as Counts
}, ['nav-counts-v4'], { revalidate: 20 })

/** Той самий горизонт, що й у черзі сайту: позавчора за київським днем */
function horizonDate(): string {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })
  const d = new Date(`${today}T12:00:00`)
  d.setDate(d.getDate() - 2)
  return d.toLocaleDateString('en-CA')
}

export async function GET() {
  const userId = await currentUserId()
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json(await counts(userId, horizonDate()), {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
