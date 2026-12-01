/**
 * Коли можна привезти замовлення.
 *
 * Три періоди на день і буфер перед кожним: за двадцять хвилин до початку
 * період закривається, бо складу потрібен час зібрати й віддати кур'єру.
 * Клієнт о 10:50 вибирає з другого й третього, а не з першого.
 */

export interface Slot {
  /** «11:00-14:00» — те, що бачить і оператор, і клієнт */
  label: string
  from: string
  to: string
}

export const SLOTS: Slot[] = [
  { label: '11:00-14:00', from: '11:00', to: '14:00' },
  { label: '14:00-17:00', from: '14:00', to: '17:00' },
  { label: '17:00-20:00', from: '17:00', to: '20:00' },
]

/**
 * Скільки хвилин до початку періоду він ще приймає замовлення.
 *
 * Запасне значення: справжнє лежить у налаштуваннях і міняється без випуску
 * нової версії — це число про те, як сьогодні їздять, а не про програму.
 */
export const BUFFER_MINUTES = 20

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** Котра зараз година у Києві, у хвилинах від опівночі. */
export function kyivMinutesNow(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now)
  const h = Number(parts.find(p => p.type === 'hour')?.value ?? 0)
  const m = Number(parts.find(p => p.type === 'minute')?.value ?? 0)
  return h * 60 + m
}

/** Сьогоднішня дата у Києві як YYYY-MM-DD. */
export function kyivToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now)
}

export interface SlotAvailability extends Slot {
  available: boolean
  /** Чому недоступний — показується поруч, щоб не здавалось поломкою */
  reason: string | null
}

/**
 * Вікна доставки з підписів складу: `{ '27': '14:00-18:00' }` → `Slot[]`.
 *
 * Підпис — першоджерело: саме його бачить покупець на сайті, і саме його
 * ми показуємо оператору. Звідти ж беремо початок і кінець, щоб не
 * тримати ті самі години вдруге.
 *
 * Порожньо або незрозуміло — повертаємо спільну трійку: краще звичні три
 * періоди, ніж порожній список і неоформлене замовлення.
 */
export function windowsFrom(
  labels: Record<string, string> | null | undefined,
): Slot[] {
  const out: Slot[] = []
  for (const raw of Object.values(labels ?? {})) {
    const m = String(raw ?? '').match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/)
    if (!m) continue
    const [, from, to] = m
    if (out.some(s => s.from === from && s.to === to)) continue
    out.push({ label: `${from}-${to}`, from, to })
  }
  return out.length ? out.sort((a, b) => minutesOf(a.from) - minutesOf(b.from)) : SLOTS
}

/**
 * Які періоди доступні на вказану дату.
 *
 * Для майбутніх днів доступні всі. Для сьогодні відпадають ті, до початку
 * яких лишилось менше за буфер — і ті, що вже тривають або минули.
 *
 * Вікна передаються ззовні, бо вони різні в різних складів: Гуртівня
 * возить до двадцятої двома вікнами 14:00-18:00 і 18:00-20:00, решта —
 * 14:00-17:00 і 17:00-20:00. Спільна трійка обрізала гуртівняному
 * оператору вечір о 16:40, коли її вікно ще навіть не починалось.
 */
export function slotsForDate(
  date: string,
  buffer: number = BUFFER_MINUTES,
  now = new Date(),
  windows: Slot[] = SLOTS,
  /** Прийом цього складу — хвилин від півночі; null означає «без власного» */
  acceptUntil: number | null = null,
): SlotAvailability[] {
  const today = kyivToday(now)

  if (date < today) {
    return windows.map(s => ({ ...s, available: false, reason: 'дата минула' }))
  }
  if (date > today) {
    return windows.map(s => ({ ...s, available: true, reason: null }))
  }

  const nowMin = kyivMinutesNow(now)

  /*
   * Прийом скінчився — на сьогодні не беремо нічого.
   *
   * Це те саме число, що стоїть на сторінці «Періоди»: «приймаємо
   * замовлення на сьогодні до». Доти воно діяло лише на замовлення з
   * сайту, а форма оператора про нього не знала — і сторінка обіцяла
   * одне, а Мерчант робив інше.
   */
  if (acceptUntil != null && nowMin >= acceptUntil) {
    return windows.map(s => ({
      ...s, available: false, reason: `приймали до ${fmt(acceptUntil)}`,
    }))
  }

  return windows.map(s => {
    const starts = minutesOf(s.from)
    const closesAt = starts - buffer
    if (nowMin >= minutesOf(s.to)) return { ...s, available: false, reason: 'період минув' }
    if (nowMin >= closesAt) {
      return { ...s, available: false, reason: `приймали до ${fmt(closesAt)}` }
    }
    return { ...s, available: true, reason: null }
  })
}

const fmt = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** Перша дата й період, які ще можна обрати — те, що форма підставляє одразу. */
export function firstAvailable(
  buffer: number = BUFFER_MINUTES,
  now = new Date(),
  windows: Slot[] = SLOTS,
  acceptUntil: number | null = null,
): { date: string; slot: string } {
  const today = kyivToday(now)
  const free = slotsForDate(today, buffer, now, windows, acceptUntil).find(s => s.available)
  if (free) return { date: today, slot: free.label }

  const tomorrow = new Date(now.getTime() + 864e5)
  return { date: kyivToday(tomorrow), slot: windows[0].label }
}

/**
 * Чи схоже це на період узагалі.
 *
 * Доти звіряли зі спільною трійкою — і «18:00-20:00» Гуртівні не
 * проходило перевірку, хоч саме його показував сайт. Справжню ж
 * перевірку робить `slotsForDate` із вікнами складу: вона каже не лише
 * «такий період є», а й «він ще відкритий».
 */
export const isValidSlot = (label: string) => /^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/.test(label)
