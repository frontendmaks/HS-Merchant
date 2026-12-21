/**
 * Періоди прийому й доставки — по складах.
 *
 * Два різні питання, які легко сплутати:
 *
 * · **Період доставки** — вікно, у яке кур'єр привезе: «14:00-18:00».
 *   Його обирає покупець на сайті, і сайт тримає ці вікна по складах.
 * · **Період прийому** — до якої години замовлення на *сьогодні* ще
 *   має сенс. Після неї найраніший можливий день — завтра.
 *
 * Довго прийом був один на всю мережу — вісімнадцята. Та Гуртівня
 * возить інакше: її останнє вікно 18:00-20:00 проти 17:00-20:00 в
 * решти. Спільне правило обрізало її покупця рівно тоді, коли її
 * вечірнє вікно лише починалось.
 *
 * Тому періоди тепер свої в кожного складу, і їх видно й можна
 * виправити руками — сторінка «Замовлення → Періоди».
 *
 * Звідки беруться значення:
 *
 *   ручна правка  →  якщо її немає, години з сайту  →  якщо й їх немає,
 *   підпис із Бітрікса (для вікон) чи загальна вісімнадцята (для прийому)
 *
 * Ручна правка переживає щоденне перечитування сайту: сайт пише у свій
 * ключ, людина — у свій. Інакше нічна синхронізація мовчки повертала б
 * усе назад, і ніхто б не зрозумів, чому.
 */
import { createServiceClient } from '@/lib/supabase/service'
import { normalizeSlot } from '@/lib/bitrix-slots'
import type { ShopHours } from '@/lib/shop-hours'

type Service = ReturnType<typeof createServiceClient>

/** Ключ ручних правок. Години з сайту лежать окремо — SHOP_HOURS_KEY */
export const PERIODS_KEY = 'delivery_periods'

/** Прийом за замовчуванням: після вісімнадцятої сьогодні вже не везуть */
export const DEFAULT_ACCEPT_UNTIL = '18:00'

export interface WarehousePeriods {
  /** Номер періоду → вікно доставки, як його бачить покупець */
  slots?: Record<string, string>
  /** До якої години беремо замовлення на сьогодні, «19:00» */
  acceptUntil?: string
}

/** Склад (у нижньому регістрі) → його періоди */
export type DeliveryPeriods = Record<string, WarehousePeriods>

/** «  Гуртівня  Онлайн » і «Гуртівня онлайн» — один склад */
export const key = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

/** «19:00» → 19 * 60 + 0. Негідний рядок → null, і тоді діє замовчування */
export function minutesOf(time: string | null | undefined): number | null {
  const m = String(time ?? '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const h = Number(m[1]); const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/** Прийом цього складу у хвилинах від півночі */
export function acceptUntilFor(
  periods: DeliveryPeriods | null | undefined,
  warehouse: string | null | undefined,
): number {
  const own = warehouse ? periods?.[key(warehouse)]?.acceptUntil : null
  return minutesOf(own) ?? minutesOf(DEFAULT_ACCEPT_UNTIL)!
}

/**
 * Чий склад показуємо оператору — обраний чи вирахуваний з адреси.
 *
 * Звідки поїде, вирішує адреса — доки людина не вирішила інакше. Її
 * вибір головніший: саме він стоїть у замовленні, саме з ним звіряється
 * приймання, і саме його вікна вона має бачити.
 *
 * Доти ж адреса перемагала завжди, і форма показувала чужі періоди:
 * оператор ставив Гуртівню, бачив ЦУМівське 17:00-20:00, натискав — і
 * діставав «Період 17:00-20:00 уже недоступний» о 13:46. Недоступний
 * він був не за часом, а за складом: Гуртівня возить 14:00-18:00 і
 * 18:00-20:00, такого вікна в неї немає зовсім.
 */
export function warehouseInPlay(
  { chosen, pinned, byAddress }:
    { chosen?: string | null; pinned?: boolean; byAddress?: string | null },
): string | null {
  const own = chosen?.trim() || null
  if (pinned && own) return own
  return byAddress?.trim() || own
}

/**
 * Вікно доставки: спершу ручна правка, тоді сайт.
 *
 * `null` означає «не знаємо» — тоді питають Бітрікс, як і доти.
 */
export function slotLabelFor(
  periods: DeliveryPeriods | null | undefined,
  hours: ShopHours | null | undefined,
  warehouse: string | null | undefined,
  slotId: string | null | undefined,
): string | null {
  const id = String(slotId ?? '').trim()
  if (!warehouse || !id || id === '0') return null
  const k = key(warehouse)
  const own = periods?.[k]?.slots?.[id]
  if (own?.trim()) return normalizeSlot(own)
  return hours?.[k]?.[id] ?? null
}

/**
 * Усі вікна доставки цього складу: номер періоду → підпис.
 *
 * Те саме злиття, що й у `slotLabelFor`, але одразу для всіх періодів —
 * таким його потребує форма ручного замовлення, якій треба показати
 * оператору вибір, а не розшифрувати одне число з угоди.
 */
export function labelsFor(
  hours: ShopHours | null | undefined,
  periods: DeliveryPeriods | null | undefined,
  warehouse: string | null | undefined,
): Record<string, string> {
  if (!warehouse) return {}
  const k = key(warehouse)
  const site = hours?.[k] ?? {}
  const own = periods?.[k]?.slots ?? {}

  const out: Record<string, string> = {}
  for (const id of new Set([...Object.keys(site), ...Object.keys(own)])) {
    const label = own[id]?.trim() ? normalizeSlot(own[id]) : site[id]
    if (label) out[id] = label
  }
  return out
}

/**
 * Злиття для екрана: що саме діє зараз і звідки воно взялось.
 *
 * Сторінці треба показати не лише значення, а й те, чи його ставила
 * людина: інакше не видно різниці між «так на сайті» й «так вирішили ми».
 */
export interface EffectiveSlot {
  id: string
  label: string
  manual: boolean
}

export interface EffectiveWarehouse {
  warehouse: string
  slots: EffectiveSlot[]
  acceptUntil: string
  acceptManual: boolean
}

export function effectivePeriods(
  hours: ShopHours,
  periods: DeliveryPeriods,
): EffectiveWarehouse[] {
  const names = new Set([...Object.keys(hours), ...Object.keys(periods)])
  const out: EffectiveWarehouse[] = []

  for (const k of names) {
    const fromSite = hours[k] ?? {}
    const own = periods[k] ?? {}
    const ids = new Set([...Object.keys(fromSite), ...Object.keys(own.slots ?? {})])

    out.push({
      warehouse: k,
      slots: [...ids]
        .map(id => ({
          id,
          label: own.slots?.[id]?.trim()
            ? normalizeSlot(own.slots[id])
            : (fromSite[id] ?? ''),
          manual: !!own.slots?.[id]?.trim(),
        }))
        .filter(s => s.label)
        .sort((a, b) => a.label.localeCompare(b.label)),
      acceptUntil: own.acceptUntil?.trim() || DEFAULT_ACCEPT_UNTIL,
      acceptManual: !!own.acceptUntil?.trim(),
    })
  }

  return out.sort((a, b) => a.warehouse.localeCompare(b.warehouse, 'uk'))
}

export async function loadPeriods(service: Service): Promise<DeliveryPeriods> {
  const { data } = await service
    .from('app_settings').select('value').eq('key', PERIODS_KEY).maybeSingle()
  return (data?.value as DeliveryPeriods | null) ?? {}
}

export async function savePeriods(
  service: Service, periods: DeliveryPeriods,
): Promise<void> {
  await service.from('app_settings').upsert({
    key: PERIODS_KEY, value: periods, updated_at: new Date().toISOString(),
  }, { onConflict: 'key' })
}
