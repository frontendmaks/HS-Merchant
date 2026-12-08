// Pure role logic — no server imports, safe for client components.

export type UserRole =
  | 'super_admin' | 'admin' | 'manager' | 'operator' | 'analyst' | 'viewer' | null

export const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Супер адміністратор',
  admin:       'Адміністратор',
  manager:     'Керівник',
  operator:    'Оператор',
  analyst:     'Аналітик',
  viewer:      'Глядач',
}

/** Higher rank = more privileges. Used for "can act on this user" checks. */
const RANK: Record<string, number> = {
  super_admin: 4,
  admin: 3,
  manager: 2,
  operator: 1,
  // Reads one screen and changes nothing, so it ranks with the other
  // read-only role rather than above anyone
  analyst: 1,
  viewer: 0,
}

export const roleRank = (role: string | null | undefined): number =>
  RANK[role ?? ''] ?? -1

/** Roles each role is allowed to hand out, highest first.
 *  Керівник may not grant anything above Оператор. */
const ASSIGNABLE: Record<string, UserRole[]> = {
  super_admin: ['super_admin', 'admin', 'manager', 'operator', 'analyst', 'viewer'],
  admin:       ['manager', 'operator', 'analyst', 'viewer'],
  manager:     ['operator', 'viewer'],
}

export const assignableRoles = (callerRole: string | null | undefined): UserRole[] =>
  ASSIGNABLE[callerRole ?? ''] ?? []

export const canAssignRole = (callerRole: string | null | undefined, target: string): boolean =>
  assignableRoles(callerRole).includes(target as UserRole)

/** Roles allowed into the users screen at all. */
/**
 * Sees the trade — what sold, where and to whom — and nothing about how the
 * team works. The operator table and the cancellation reasons are about people
 * here, not about the market, so they stay out of this role's view; the page
 * does not render them and the server does not send them.
 */
export const isAnalyst = (role: string | null | undefined) => role === 'analyst'

export const canManageUsers = (role: string | null | undefined): boolean =>
  assignableRoles(role).length > 0

/** Can the caller edit/deactivate/delete a user who currently holds targetRole?
 *  Requires strictly higher rank, so peers can never act on each other. */
export const canManageUser = (
  callerRole: string | null | undefined,
  targetRole: string | null | undefined
): boolean => canManageUsers(callerRole) && roleRank(callerRole) > roleRank(targetRole)

// --- Page access ---------------------------------------------------------

/** Roles that may open each section. Keep in sync with components/Sidebar.tsx. */
/**
 * Глядач дивиться на роботу, але не бере в ній участі.
 *
 * Чотири сторінки, і всі лише на перегляд: товари, синхронізації, замовлення,
 * користувачі. Жодної дії — ні запустити синк, ні змінити статус, ні
 * відредагувати товар. Заборони стоять і в інтерфейсі, і на сервері: кнопка,
 * якої не видно, не заважає звернутись до адреси напряму.
 */
export const PAGE_ROLES = {
  dashboard: ['super_admin', 'admin'],
  products:  ['super_admin', 'admin', 'viewer'],
  feeds:     ['super_admin', 'admin'],
  syncs:     ['super_admin', 'admin', 'manager', 'viewer'],
  /** Стан системи — те саме коло, що й синхронізації: це не дані, а
   *  технічний стан, і дивляться на нього ті, хто за нього відповідає */
  health:    ['super_admin', 'admin', 'manager', 'viewer'],
  analytics: ['super_admin', 'admin', 'manager', 'analyst'],
  // Our margin against named rivals, and the rivals we watch. Commercial
  // strategy rather than trade figures, so it stays outside the analyst's view.
  priceMonitor: ['super_admin', 'admin', 'manager'],
  orders:    ['super_admin', 'admin', 'manager', 'operator', 'viewer'],
  /** Приймання замовлень телефоном — Глядач лише дивиться, тож сюди не ходить */
  manualOrders: ['super_admin', 'admin', 'manager', 'operator'],
  /** База клієнтів — персональні дані, тож лише ті, хто з ними працює */
  customers: ['super_admin', 'admin', 'manager', 'operator'],
  requests:  ['super_admin', 'admin', 'manager', 'operator'],
  /** Everyone has a newsfeed; which pieces land in it is decided per piece
   *  by its audience — see lib/news.ts */
  news:      ['super_admin', 'admin', 'manager', 'operator'],
  // An analyst opens this to see who is who; acting on a user needs a role
  // that can grant one, which is checked per action rather than per page
  users:     ['super_admin', 'admin', 'manager', 'analyst', 'viewer'],
  /**
   * Баланси майданчиків — це гроші, а не робота з замовленнями.
   *
   * Дивляться ті, хто за них платить: оператору з цього числа нічого
   * робити, а порожній рахунок Rozetka зупиняє продажі.
   */
  balances: ['super_admin', 'admin', 'manager'],
  /** Токени чужих сервісів — лише ті, хто відповідає за систему */
  integrations: ['super_admin', 'admin'],
  /** Листування з покупцями — хто й так з ними розмовляє */
  chats: ['super_admin', 'admin', 'manager', 'operator'],
  /** Operators plan their own week here; management approves it */
  schedule:  ['super_admin', 'admin', 'manager', 'operator'],
  /** The change journal exposes who did what — management only */
  orderJournal: ['super_admin', 'admin', 'manager'],
  /** Anyone may ask for a product to be taken out of sale — an operator on the
   *  phone hears "it is off the shelf" before anyone else does. Who decides is
   *  a separate question, and a narrower one: see canDecideRemoval. */
  productRemovals: ['super_admin', 'admin', 'manager', 'operator'],
  /**
   * Періоди прийому й доставки.
   *
   * Дивляться всі, хто працює з замовленнями, — оператор має бачити, до
   * котрої години ще бере замовлення на сьогодні. Міняє той, хто
   * відповідає за склад: зсув прийому — це обіцянка, яку комусь
   * виконувати. Перевірка на зміну стоїть у маршруті окремо.
   */
  deliveryPeriods: ['super_admin', 'admin', 'manager'],
} as const

export const canAccess = (
  page: keyof typeof PAGE_ROLES,
  role: string | null | undefined
): boolean => (PAGE_ROLES[page] as readonly string[]).includes(role ?? '')
