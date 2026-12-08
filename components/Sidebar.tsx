'use client'
import Link from 'next/link'
import { sharedJson } from '@/lib/shared-json'
import { usePathname, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useEffect, useState } from 'react'
import { isChromeless } from '@/lib/chromeless'
import { PAGE_ROLES, ROLE_LABELS } from '@/lib/roles'
import { usePresence } from '@/lib/presence'
import { useTheme } from '@/lib/use-theme'
import NotificationBell from '@/components/NotificationBell'

interface SubItem {
  href: string
  label: string
  roles: readonly string[]
  children?: readonly SubItem[]
}

/**
 * Підпункт меню, який сам може мати підпункти.
 *
 * Два рівні тут не прикраса: чати ведуть із покупцями майданчиків, а
 * періоди й зони описують доставку з сайту. Пласким списком усі чотири
 * стояли поруч під «Замовленнями» й виглядали однаково дотичними до
 * обох джерел.
 *
 * Батько з дітьми світиться лише тоді, коли відкрито саме його: інакше
 * на сторінці періодів червоніли б два рядки одразу й було б незрозуміло,
 * де ти.
 */
function NavSub({
  item, role, path, counts, onNavigate,
}: {
  item: SubItem
  role: string | null | undefined
  path: string
  counts: NavCounts | null
  onNavigate: () => void
}) {
  const kids = (item.children ?? [])
    .filter(c => !role || c.roles.includes(role))

  const active = kids.length
    ? path === item.href
    : path === item.href || path.startsWith(item.href + '/')

  return (
    <div>
      <Link
        href={item.href}
        onClick={onNavigate}
        className={`flex items-center px-3 h-11 lg:h-auto lg:py-2 rounded-lg text-sm
                    transition-colors ${
          active
            ? 'bg-red-600 text-white'
            : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
        }`}
      >
        <span className="flex-1 min-w-0 truncate">{item.label}</span>
        <span className="flex items-center gap-1 shrink-0">
          {badgesFor(item.href, counts).map(b => (
            <NavBadge key={b.title} count={b.count} tone={b.tone} title={b.title} />
          ))}
        </span>
      </Link>

      {kids.length > 0 && (
        <div className="mt-1 ml-3 pl-3 border-l border-zinc-800 space-y-1">
          {kids.map(kid => (
            <NavSub
              key={kid.href}
              item={kid}
              role={role}
              path={path}
              counts={counts}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// Access per nav item comes from lib/roles.ts, shared with the page guards
const nav = [
  { href: '/',         label: 'Дашборд',       icon: '▦', roles: PAGE_ROLES.dashboard },
  { href: '/products', label: 'Товари',         icon: '◈', roles: PAGE_ROLES.products },
  { href: '/feeds',    label: 'Фіди',           icon: '⊞', roles: PAGE_ROLES.feeds },
  {
    href: '/analytics', label: 'Аналітика', icon: '◑', roles: PAGE_ROLES.analytics,
    // Folded away until it is wanted: Аналітика is a page people open on its
    // own, and a permanent sub-item under it is one more line to read past
    collapsible: true,
    children: [
      { href: '/analytics/prices', label: 'Моніторинг цін', roles: PAGE_ROLES.priceMonitor },
    ],
  },
  { href: '/syncs',    label: 'Синхронізації',  icon: '↻', roles: PAGE_ROLES.syncs },
  { href: '/health',   label: 'Стан системи',   icon: '♥', roles: PAGE_ROLES.health },
  // Поруч зі станом системи: і те, і те — про те, чи завтра все працюватиме.
  // Порожній рахунок Rozetka зупиняє продажі так само надійно, як зламаний крон.
  { href: '/balances', label: 'Баланси',        icon: '₴', roles: PAGE_ROLES.balances },
  {
    href: '/orders', label: 'Замовлення', icon: '◷', roles: PAGE_ROLES.orders,
    // Сама вкладка показує потік, працюють у під'вкладках: у маркетплейсних і
    // замовлень із сайту майже нічого спільного в полях, і один список на двох
    // був би наполовину порожній у кожному рядку
    // Далі по джерелу замовлення, і те, що стосується лише його, — під ним:
    // чати ведуть із покупцями майданчиків, а періоди й зони описують
    // доставку з сайту. Пласким списком вони стояли поруч і виглядали
    // однаково важливими для обох.
    children: [
      {
        href: '/orders/marketplaces', label: 'Маркетплейси', roles: PAGE_ROLES.orders,
        children: [
          { href: '/chats', label: 'Чати', roles: PAGE_ROLES.chats },
        ],
      },
      {
        href: '/orders/site', label: 'Сайт', roles: PAGE_ROLES.orders,
        children: [
          // Заявки на сети з сайту — їх спершу обдзвонюють, тож вони в
          // окремому списку, а не в черзі дня
          { href: '/orders/site/sets', label: 'Сети', roles: PAGE_ROLES.orders },
          { href: '/orders/site/periods', label: 'Періоди', roles: PAGE_ROLES.orders },
          { href: '/orders/zones', label: 'Зони доставки', roles: PAGE_ROLES.orders },
        ],
      },
    ],
  },
  { href: '/customers', label: 'Клієнти',       icon: '☻', roles: PAGE_ROLES.customers },
  { href: '/news',     label: 'Новини',         icon: '◫', roles: PAGE_ROLES.news },
  {
    href: '/requests', label: 'Запити', icon: '✉', roles: PAGE_ROLES.requests,
    // Indented under Запити rather than made a collapsible section: the badge
    // on Запити is the reason anyone looks at this part of the menu, and a
    // group header cannot carry it.
    children: [
      { href: '/products/removals', label: 'Зняття з продажу', roles: PAGE_ROLES.productRemovals },
    ],
  },
  { href: '/integrations', label: 'Інтеграції', icon: '⇄', roles: PAGE_ROLES.integrations },
  { href: '/users',    label: 'Користувачі',    icon: '◉', roles: PAGE_ROLES.users },
]

/** Sections with more than one page. Rendered as a collapsible group whose
 *  visibility follows the items left after the role filter. */
const groups = [
  {
    label: 'Оператори',
    icon: '☰',
    items: [
      { href: '/operators/schedule', label: 'Графік роботи', roles: PAGE_ROLES.schedule },
    ],
  },
]

interface Profile {
  full_name: string | null
  email: string
  role: string
}

interface NavCounts {
  requests: { new: number; inProgress: number }
  /** Замовлення майданчиків — за їхніми ж статусами */
  marketplace: { new: number; processing: number }
  /** Черга дня з сайту: ще не на комплектації, і з них — із хибою */
  site: { queue: number; attention: number }
  /** Заявки на сети, які лишилось обдзвонити */
  sets: { todo: number }
  /** Непрочитані повідомлення покупців у всіх чатах */
  chats?: { unread: number }
}

interface Badge { count: number; tone: 'grey' | 'red'; title: string }

/**
 * Яке число належить якому пункту.
 *
 * Числа стоять біля тієї вкладки, яка з ними працює, а не біля розділу
 * згори: «99+» на «Замовленнях» рахувало маркетплейсні статуси по всіх
 * замовленнях гуртом — і ні на що не відповідало.
 */
function badgesFor(href: string, c: NavCounts | null): Badge[] {
  switch (href) {
    case '/requests':
      return [
        { count: c?.requests.new ?? 0,        tone: 'grey', title: 'Не взяті в роботу' },
        { count: c?.requests.inProgress ?? 0, tone: 'red',  title: 'В роботі' },
      ]
    case '/orders/marketplaces':
      return [
        { count: c?.marketplace.new ?? 0,        tone: 'grey', title: 'Нові' },
        { count: c?.marketplace.processing ?? 0, tone: 'red',  title: 'Опрацьовуються' },
      ]
    case '/orders/site':
      return [
        { count: c?.site.queue ?? 0,     tone: 'grey', title: 'Ще не на комплектації' },
        { count: c?.site.attention ?? 0, tone: 'red',  title: 'Потребують уваги' },
      ]
    case '/orders/site/sets':
      return [{ count: c?.sets.todo ?? 0, tone: 'grey', title: 'Лишилось обдзвонити' }]
    case '/chats':
      return [{ count: c?.chats?.unread ?? 0, tone: 'red', title: 'Непрочитані повідомлення' }]
    default:
      return []
  }
}

const COUNTS_POLL_MS = 30_000

/** Grey = waiting to be picked up, red = already being worked on. */
function NavBadge({ count, tone, title }: { count: number; tone: 'grey' | 'red'; title: string }) {
  if (count <= 0) return null
  return (
    <span
      title={title}
      className={`min-w-[20px] h-5 px-1.5 inline-flex items-center justify-center rounded-full text-[11px] font-semibold tabular-nums ${
        tone === 'red' ? 'bg-red-600 text-white' : 'bg-zinc-700 text-zinc-200'
      }`}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

/** Dark or light, remembered in this browser. Two explicit choices rather
 *  than one toggle: a switch makes you read its icon to learn what it will
 *  do, where a pair shows which one you are in. */
function ThemeSwitch() {
  const [theme, setTheme] = useTheme()
  const options: { key: 'dark' | 'light'; label: string; icon: string }[] = [
    { key: 'dark',  label: 'Темна',  icon: '◐' },
    { key: 'light', label: 'Світла', icon: '◑' },
  ]
  return (
    <div className="flex gap-1 p-1 rounded-lg bg-zinc-800/50">
      {options.map(o => (
        <button
          key={o.key}
          type="button"
          onClick={() => setTheme(o.key)}
          aria-pressed={theme === o.key}
          className={`flex-1 flex items-center justify-center gap-1.5 px-2 h-11 lg:h-auto
                      lg:py-1.5 rounded-md text-xs transition-colors ${
            theme === o.key
              ? 'bg-zinc-700 text-white'
              : 'text-zinc-400 hover:text-white'
          }`}
        >
          <span>{o.icon}</span>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A section that expands to its pages. Opens itself when one of them is the
 *  page you are on, so a reload never hides where you are. */
function NavGroup({ group, path, onNavigate }: {
  group: { label: string; icon: string; items: { href: string; label: string }[] }
  path: string
  onNavigate: () => void
}) {
  const holdsCurrent = group.items.some(i => path === i.href || path.startsWith(i.href + '/'))
  const [open, setOpen] = useState(holdsCurrent)

  useEffect(() => { if (holdsCurrent) setOpen(true) }, [holdsCurrent])

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className={`w-full flex items-center gap-3 px-3 h-11 lg:h-auto lg:py-2.5 rounded-lg
                    text-sm transition-colors ${
          holdsCurrent && !open
            ? 'text-white bg-zinc-800/60'
            : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
        }`}
      >
        <span className="text-base">{group.icon}</span>
        <span className="flex-1 text-left">{group.label}</span>
        <span className={`text-[10px] text-zinc-500 transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
      </button>

      {open && (
        <div className="mt-1 ml-4 pl-3 border-l border-zinc-800 space-y-1">
          {group.items.map(item => {
            const active = path === item.href || path.startsWith(item.href + '/')
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                className={`flex items-center px-3 h-11 lg:h-auto lg:py-2 rounded-lg text-sm
                                transition-colors ${
                  active ? 'bg-red-600 text-white' : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
                }`}
              >
                {item.label}
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default function Sidebar() {
  const path = usePathname()
  const router = useRouter()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [userId, setUserId] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [desktop, setDesktop] = useState(false)
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)')
    const sync = () => setDesktop(media.matches)
    sync(); media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  const [counts, setCounts] = useState<NavCounts | null>(null)

  // Marks this user online on every page for as long as the tab is open
  usePresence(userId)

  const supabase = createClient()

  useEffect(() => {
    let activeUser: string | null = null
    let alive = true
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      activeUser = session?.user.id ?? null
      if (!session) { setUserId(null); setProfile(null); setLoaded(true); return }
      setUserId(session.user.id)
      // Never await Supabase inside its auth callback (auth lock).
      setTimeout(async () => {
      const { data } = await supabase
        .from('profiles')
        .select('full_name,email,role')
        .eq('id', session.user.id)
        .single()
      if (!alive || activeUser !== session.user.id) return
      setProfile(data ?? { full_name: null, email: session.user.email || '', role: 'viewer' })
      setLoaded(true)
      }, 0)
    })
    return () => { alive = false; subscription.unsubscribe() }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Badge figures: polled, and re-read on navigation so acting on a request or
  // order updates the count as soon as you leave the page.
  useEffect(() => {
    let alive = true
    let inFlight = false
    const load = async () => {
      if (document.visibilityState !== 'visible' || inFlight) return
      if (!userId) { if (alive) setCounts(null); return }
      try {
        inFlight = true
        const data = await sharedJson<NavCounts>('/api/nav-counts', userId, 20000)
        if (alive) setCounts(data)
      } catch {
        // A failed poll just leaves the previous figures on screen
      } finally { inFlight = false }
    }
    void load()
    const timer = setInterval(load, COUNTS_POLL_MS)
    document.addEventListener('visibilitychange', load)
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', load) }
  }, [userId, path])

  // Escape closes the drawer, matching the backdrop tap.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  async function handleSignOut() {
    await supabase.auth.signOut()
    router.push('/login')
    router.refresh()
  }

  if (isChromeless(path)) return null

  const role = profile?.role
  const visibleNav = loaded && role
    ? nav.filter(item => (item.roles as readonly string[]).includes(role))
    : []

  const visibleGroups = loaded && role
    ? groups
        .map(g => ({ ...g, items: g.items.filter(i => (i.roles as readonly string[]).includes(role)) }))
        .filter(g => g.items.length > 0)
    : []

  return (
    <>
      {/* Mobile top bar — the only way to reach the nav below lg */}
      <header className="lg:hidden fixed top-0 inset-x-0 z-40 h-14 bg-zinc-900 border-b border-zinc-800 flex items-center gap-3 px-4">
        <button
          onClick={() => setOpen(true)}
          aria-label="Відкрити меню"
          aria-expanded={open}
          className="w-11 h-11 -ml-1 flex flex-col items-center justify-center gap-[3px] rounded-lg text-zinc-300 hover:bg-zinc-800 transition-colors"
        >
          <span className="block w-4 h-px bg-current" />
          <span className="block w-4 h-px bg-current" />
          <span className="block w-4 h-px bg-current" />
        </button>
        <img src="/logo.svg" alt="" className="w-7 h-7 rounded-full" />
        <span className="text-white font-semibold text-sm">HS Merchant</span>
        <div className="ml-auto">
          <NotificationBell userId={userId} enabled={loaded && !!profile && !desktop} />
        </div>
      </header>

      {/* Backdrop — only rendered while the drawer is open */}
      {open && (
        <div
          onClick={() => setOpen(false)}
          className="lg:hidden fixed inset-0 z-40 bg-black/60"
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed top-0 left-0 z-50 h-screen w-60 bg-zinc-900 border-r border-zinc-800 flex flex-col transition-transform duration-200 ease-out ${
          open ? 'translate-x-0' : '-translate-x-full'
        } lg:translate-x-0`}
      >
      {/* Logo */}
      <div className="px-6 py-5 border-b border-zinc-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <img src="/logo.svg" alt="Галицька Свіжина" className="w-9 h-9 rounded-full shrink-0" />
          <div className="min-w-0">
            <div className="text-white font-semibold text-sm leading-tight truncate">HS Merchant</div>
            <div className="text-zinc-500 text-xs truncate">Агрегатор фідів</div>
          </div>
        </div>
        <button
          onClick={() => setOpen(false)}
          aria-label="Закрити меню"
          className="lg:hidden w-11 h-11 shrink-0 flex items-center justify-center rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
        >
          ✕
        </button>
      </div>

      {/* Nav — scrolls on short screens (e.g. phone in landscape) */}
      <nav className="flex-1 min-h-0 overflow-y-auto px-3 py-4 space-y-1">
        {visibleNav.map(({ href, label, icon, children, collapsible }) => {
          const active = path === href
          const badges = badgesFor(href, counts)
          const subPages = (children ?? [])
            .filter(c => !role || (c.roles as readonly string[]).includes(role))

          // A folded section opens itself when you are already inside it —
          // otherwise the menu would hide the page you are looking at
          const inside = subPages.some(
            c => path === c.href || path.startsWith(c.href + '/'))
          const showSubs = subPages.length > 0
            && (!collapsible || inside || expanded.has(href))

          return (
            <div key={href}>
            <Link
              href={href}
              // Closes the drawer on tap, so it does not stay over the page it opened
              onClick={() => setOpen(false)}
              className={`flex items-center gap-3 px-3 h-11 lg:h-auto lg:py-2.5 rounded-lg
                          text-sm transition-colors ${
                active
                  ? 'bg-red-600 text-white'
                  : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
              }`}
            >
              <span className="text-base">{icon}</span>
              <span className="flex-1 min-w-0 truncate">{label}</span>
              {collapsible && subPages.length > 0 && (
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={showSubs ? 'Згорнути' : 'Розгорнути'}
                  onClick={e => {
                    // The row is a link to the page; only the arrow folds it
                    e.preventDefault()
                    e.stopPropagation()
                    setExpanded(prev => {
                      const next = new Set(prev)
                      if (next.has(href)) next.delete(href); else next.add(href)
                      return next
                    })
                  }}
                  className={`shrink-0 px-1 text-xs transition-transform ${
                    showSubs ? 'rotate-90' : ''
                  }`}
                >
                  ›
                </span>
              )}
              {badges.length > 0 && (
                <span className="flex items-center gap-1 shrink-0">
                  {badges.map(b => (
                    <NavBadge key={b.title} count={b.count} tone={b.tone} title={b.title} />
                  ))}
                </span>
              )}
            </Link>

            {showSubs && (
              <div className="mt-1 ml-4 pl-3 border-l border-zinc-800 space-y-1">
                {subPages.map(sub => (
                  <NavSub
                    key={sub.href}
                    item={sub}
                    role={role}
                    path={path}
                    counts={counts}
                    onNavigate={() => setOpen(false)}
                  />
                ))}
              </div>
            )}
            </div>
          )
        })}

        {visibleGroups.map(group => (
          <NavGroup
            key={group.label}
            group={group}
            path={path}
            onNavigate={() => setOpen(false)}
          />
        ))}
      </nav>

      {/* User info + sign out */}
      <div className="px-3 py-4 border-t border-zinc-800 space-y-2 shrink-0">
        {/* Below lg the bell lives in the mobile top bar instead */}
        <div className="hidden lg:block">
          <NotificationBell userId={userId} enabled={loaded && !!profile && desktop} />
        </div>
        {loaded && profile && (
          <div className="px-3 py-2.5 rounded-lg bg-zinc-800/50">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-full bg-zinc-700 flex items-center justify-center text-zinc-300 text-xs font-semibold shrink-0">
                {(profile.full_name || profile.email).slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-white text-xs font-medium truncate">
                  {profile.full_name || profile.email}
                </div>
                <div className="text-zinc-500 text-xs truncate">
                  {ROLE_LABELS[profile.role] || profile.role}
                </div>
              </div>
            </div>
          </div>
        )}
<ThemeSwitch />

        <button
          onClick={handleSignOut}
          className="w-full flex items-center gap-3 px-3 h-11 lg:h-auto lg:py-2 rounded-lg text-sm text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
        >
          <span>⎋</span>
          Вийти
        </button>
        <div className="px-3 text-zinc-600 text-xs">Галицька Свіжина © 2026</div>
      </div>
      </aside>
    </>
  )
}
