import { useEffect, useState, type ReactNode } from 'react'
import {
  BookOpen,
  CalendarDays,
  GraduationCap,
  Home,
  Inbox,
  ListChecks,
  Moon,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Sun
} from 'lucide-react'
import { useHub, type Route } from '@/store'
import { cn, isItemDone, needsReconnect, relative } from '@/lib/utils'
import brandLogo from '@/assets/brand-logo.png'

function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <img
      src={brandLogo}
      alt="LUMS Hub"
      width={size}
      height={size}
      draggable={false}
      className="shrink-0 select-none object-contain"
    />
  )
}

function useNavCounts() {
  const { state, updateInfo } = useHub()
  const week = Date.now() + 7 * 24 * 3600_000
  const dueSoon = state.items.filter((i) => !i.isReference && !isItemDone(i, state) && new Date(i.due).getTime() < week).length
  const unreadInbox =
    state.emails.filter((e) => (e.tier ? e.tier !== 'muted' : e.important) && !state.user.read[e.id]).length +
    state.slack.filter((s) => s.mention && !state.user.read[s.id]).length +
    (state.piazza ?? []).filter((p) => (p.instructor || p.pinned) && !state.user.read[p.id]).length
  const lastSync = state.sources
    .map((s) => s.lastSync)
    .filter(Boolean)
    .sort()
    .pop()
  const hasAuthAlert = state.sources.some(needsReconnect)
  const hasAppUpdate = !!updateInfo?.hasUpdate
  return { dueSoon, unreadInbox, lastSync, hasAuthAlert, hasAppUpdate }
}

/** Frameless Linear-style Desktop & iPad Left Rail (`220px`). */
export function DesktopRail({ onOpenSearch }: { onOpenSearch?: () => void }) {
  const { state, route, navigate, sync, syncing, isDark, toggleTheme } = useHub()
  const { dueSoon, unreadInbox, lastSync, hasAuthAlert, hasAppUpdate } = useNavCounts()
  const isMacDesktop = typeof window !== 'undefined' && window.hubPlatform === 'darwin'
  const isAppleKeys =
    isMacDesktop || (typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent))

  const isCoursesArea = route === '/courses' || route === '/grades'

  const items: { id: string; to: Route; label: string; icon: ReactNode; active: boolean; count?: number }[] = [
    { id: 'today', to: '/today', label: 'Today', icon: <Home size={15} />, active: route === '/today' },
    { id: 'deadlines', to: '/deadlines', label: 'Deadlines', icon: <ListChecks size={15} />, active: route === '/deadlines', count: dueSoon },
    { id: 'schedule', to: '/calendar', label: 'Schedule', icon: <CalendarDays size={15} />, active: route === '/calendar' },
    { id: 'courses', to: '/courses', label: 'Courses', icon: <BookOpen size={15} />, active: isCoursesArea },
    { id: 'inbox', to: '/inbox', label: 'Inbox', icon: <Inbox size={15} />, active: route === '/inbox', count: unreadInbox }
  ]

  return (
    <aside className="hidden h-full w-[220px] shrink-0 flex-col border-r border-line bg-rail pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:flex">
      {/* Seamless draggable brand header (clears macOS traffic lights at x:14..74 on darwin) */}
      <div className={cn('drag flex h-12 shrink-0 items-center gap-2.5 pr-4', isMacDesktop ? 'pl-[78px]' : 'pl-4')}>
        <BrandMark size={22} />
        <span className="truncate text-[13.5px] font-semibold tracking-tight text-fg">LUMS Hub</span>
      </div>

      {/* Minimal search bar */}
      <div className="px-3 pb-2">
        <button
          onClick={onOpenSearch}
          className="flex h-8 w-full items-center gap-2 rounded-lg border border-line bg-panel px-2.5 text-xs text-muted transition hover:border-fg/20 hover:text-fg"
        >
          <Search size={13} />
          <span className="flex-1 text-left">Search</span>
          <kbd className="text-[10px] font-medium text-muted/80">{isAppleKeys ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
      </div>

      {/* Scrollable core views + 1-click course list */}
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2.5 py-1">
        {items.map((item) => (
          <button
            key={item.id}
            onClick={() => navigate(item.to)}
            className={cn(
              'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors',
              item.active
                ? 'bg-panel font-semibold text-fg shadow-2xs'
                : 'text-muted hover:bg-panel/60 hover:text-fg'
            )}
          >
            <span className={cn(item.active ? 'text-fg' : 'text-muted')}>{item.icon}</span>
            <span className="flex-1 text-left">{item.label}</span>
            {!!item.count && (
              <span className="text-[11px] font-medium text-muted tabular-nums">{item.count}</span>
            )}
          </button>
        ))}

        {state.courses.some((c) => !c.isFutureTerm) && (
          <>
            <div className="px-2.5 pt-5 pb-1 text-[10.5px] font-semibold tracking-wider text-muted/80 uppercase">
              Courses
            </div>
            {state.courses
              .filter((c) => !c.isFutureTerm)
              .map((c) => {
              const to = `/courses/${c.id}` as Route
              const active = route === to
              return (
                <button
                  key={c.id}
                  onClick={() => navigate(to)}
                  className={cn(
                    'flex h-7 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] transition-colors',
                    active ? 'bg-panel font-semibold text-fg shadow-2xs' : 'text-muted hover:bg-panel/60 hover:text-fg'
                  )}
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                  <span className="truncate text-left">{c.code}</span>
                </button>
              )
            })}
          </>
        )}
      </nav>

      {/* Quiet utility footer */}
      <div className="flex shrink-0 items-center justify-between border-t border-line px-3 py-2.5">
        <button
          onClick={sync}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-xs text-muted transition hover:text-fg"
          title="Sync all accounts"
        >
          <RefreshCw size={13} className={cn('shrink-0', syncing && 'spin text-fg')} />
          <span className="truncate">{syncing ? 'Syncing…' : lastSync ? relative(lastSync) : 'Sync'}</span>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            onClick={toggleTheme}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-muted transition hover:bg-panel hover:text-fg"
            title={isDark ? 'Switch to Light' : 'Switch to Dark'}
          >
            {isDark ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <button
            onClick={() => navigate('/settings')}
            className={cn(
              'relative flex h-7 w-7 items-center justify-center rounded-lg transition',
              route === '/settings' ? 'bg-panel text-fg shadow-2xs' : 'text-muted hover:bg-panel hover:text-fg'
            )}
            title={hasAuthAlert ? 'Account needs reconnect — open Settings' : hasAppUpdate ? 'Update available' : 'Settings'}
          >
            <SettingsIcon size={14} />
            {(hasAuthAlert || hasAppUpdate) && (
              <span className={cn('absolute top-1 right-1 h-1.5 w-1.5 rounded-full', hasAuthAlert ? 'bg-danger' : 'bg-ok')} />
            )}
          </button>
        </div>
      </div>
    </aside>
  )
}

/** Shared minimal 2-way segmented switcher for Courses and Grades. */
export function StudyTabs() {
  const { route, navigate } = useHub()
  const active: 'courses' | 'grades' = route === '/grades' ? 'grades' : 'courses'

  const tabs: { id: 'courses' | 'grades'; to: Route; label: string; icon: ReactNode }[] = [
    { id: 'courses', to: '/courses', label: 'Courses', icon: <BookOpen size={13} /> },
    { id: 'grades', to: '/grades', label: 'Grades', icon: <GraduationCap size={13} /> }
  ]

  return (
    <div className="mb-4 inline-flex w-full rounded-xl border border-line bg-panel-2 p-1 sm:w-auto">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => navigate(t.to)}
          className={cn(
            'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg px-4 text-xs font-medium transition-all sm:flex-none',
            active === t.id ? 'bg-panel font-semibold text-fg shadow-2xs' : 'text-muted hover:text-fg'
          )}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  )
}

function mobileTitleFor(route: Route): string {
  if (route === '/today') return 'Today'
  if (route === '/deadlines') return 'Deadlines'
  if (route === '/calendar') return 'Schedule'
  if (route === '/courses') return 'Courses'
  if (route === '/grades') return 'Grades'
  if (route === '/inbox') return 'Inbox'
  if (route === '/settings') return 'Settings'
  return 'Course'
}

/** Crisp Native Mobile Top Header + Edge-to-Edge Docked Bottom Tab Bar. */
export function PhoneNav({ onOpenSearch }: { onOpenSearch?: () => void }) {
  const { route, navigate, sync, syncing, isDark, toggleTheme } = useHub()
  const { dueSoon, unreadInbox, hasAuthAlert, hasAppUpdate } = useNavCounts()
  const [keyboardOpen, setKeyboardOpen] = useState(() => !!(window as any).__lumsImeOpen)

  useEffect(() => {
    let maxHeight = window.innerHeight || screen.height

    const onNativeIme = (e: Event) => {
      const open = !!(e as CustomEvent<{ open: boolean }>).detail?.open
      setKeyboardOpen(open)
      if (!open && window.innerHeight > maxHeight) maxHeight = window.innerHeight
    }

    const onResize = () => {
      const h = window.visualViewport ? window.visualViewport.height : window.innerHeight
      if (h > maxHeight) maxHeight = h
      if (typeof (window as any).__lumsImeOpen === 'boolean') {
        setKeyboardOpen(!!(window as any).__lumsImeOpen)
      } else {
        setKeyboardOpen(maxHeight - h > 140)
      }
    }

    window.addEventListener('lumshub:ime', onNativeIme)
    window.addEventListener('resize', onResize)
    window.visualViewport?.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('lumshub:ime', onNativeIme)
      window.removeEventListener('resize', onResize)
      window.visualViewport?.removeEventListener('resize', onResize)
    }
  }, [])

  const isCoursesArea = route === '/courses' || route.startsWith('/courses/') || route === '/grades'

  const dockTabs: { id: string; to: Route; icon: ReactNode; label: string; active: boolean; badge?: number }[] = [
    { id: 'today', to: '/today', icon: <Home size={20} strokeWidth={1.9} />, label: 'Today', active: route === '/today' },
    { id: 'deadlines', to: '/deadlines', icon: <ListChecks size={20} strokeWidth={1.9} />, label: 'Deadlines', active: route === '/deadlines', badge: dueSoon },
    { id: 'schedule', to: '/calendar', icon: <CalendarDays size={20} strokeWidth={1.9} />, label: 'Schedule', active: route === '/calendar' },
    { id: 'courses', to: '/courses', icon: <BookOpen size={20} strokeWidth={1.9} />, label: 'Courses', active: isCoursesArea },
    { id: 'inbox', to: '/inbox', icon: <Inbox size={20} strokeWidth={1.9} />, label: 'Inbox', active: route === '/inbox', badge: unreadInbox }
  ]

  return (
    <>
      <header className="sticky top-0 z-30 flex h-[calc(3.25rem+env(safe-area-inset-top))] shrink-0 items-center justify-between border-b border-line bg-bg/92 pt-[env(safe-area-inset-top)] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] backdrop-blur-xl md:hidden">
        <div className="flex items-center gap-2.5">
          <BrandMark size={24} />
          <span className="text-[17px] font-semibold tracking-tight text-fg">{mobileTitleFor(route)}</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={onOpenSearch}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-muted active:bg-panel-2 active:text-fg"
            aria-label="Search"
          >
            <Search size={18} />
          </button>
          <button
            onClick={sync}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-muted active:bg-panel-2 active:text-fg"
            aria-label="Sync"
          >
            <RefreshCw size={17} className={cn(syncing && 'spin text-fg')} />
          </button>
          <button
            onClick={toggleTheme}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-muted active:bg-panel-2 active:text-fg"
            aria-label="Theme"
          >
            {isDark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
          <button
            onClick={() => navigate('/settings')}
            className={cn(
              'relative flex h-9 w-9 items-center justify-center rounded-xl transition',
              route === '/settings' ? 'bg-accent text-accent-fg' : 'text-muted active:bg-panel-2'
            )}
            aria-label="Settings"
          >
            <SettingsIcon size={18} />
            {(hasAuthAlert || hasAppUpdate) && (
              <span className={cn('absolute top-1.5 right-1.5 h-2 w-2 rounded-full', hasAuthAlert ? 'bg-danger' : 'bg-ok')} />
            )}
          </button>
        </div>
      </header>

      <nav
        className={cn(
          'fixed right-0 bottom-0 left-0 z-40 flex items-center justify-around border-t border-line bg-panel pt-1.5 pr-[max(0.25rem,env(safe-area-inset-right))] pb-[max(0.4rem,env(safe-area-inset-bottom))] pl-[max(0.25rem,env(safe-area-inset-left))] md:hidden',
          keyboardOpen && 'hidden'
        )}
      >
        {dockTabs.map((t) => (
          <button
            key={t.id}
            onClick={() => navigate(t.to)}
            className={cn(
              'relative flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-medium transition-colors active:scale-95',
              t.active ? 'font-semibold text-fg' : 'text-muted'
            )}
          >
            <span className="relative">
              {t.icon}
              {!!t.badge && (
                <span className="absolute -top-1 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-white">
                  {t.badge > 9 ? '9+' : t.badge}
                </span>
              )}
            </span>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </>
  )
}
