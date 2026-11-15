import type { ReactNode } from 'react'
import {
  BookOpen,
  CalendarDays,
  GraduationCap,
  Home,
  Inbox,
  ListChecks,
  RefreshCw,
  Settings as SettingsIcon
} from 'lucide-react'
import { useHub, type Route } from '@/store'
import { cn, isItemDone, relative } from '@/lib/utils'

function NavItem({
  to,
  icon,
  label,
  badge
}: {
  to: Route
  icon: ReactNode
  label: string
  badge?: number
}) {
  const { route, navigate } = useHub()
  const active = route === to || (to !== '/today' && route.startsWith(to))
  return (
    <button
      onClick={() => navigate(to)}
      className={cn(
        'flex h-9 w-full items-center gap-3 rounded-lg px-3 text-sm transition',
        active ? 'bg-accent/15 font-medium text-fg' : 'text-muted hover:bg-panel-2 hover:text-fg'
      )}
    >
      <span className={cn(active && 'text-accent')}>{icon}</span>
      <span className="flex-1 text-left">{label}</span>
      {!!badge && (
        <span
          className={cn(
            'min-w-5 rounded-full px-1.5 text-center text-[11px] leading-5 font-semibold',
            active ? 'bg-accent text-accent-fg' : 'bg-panel-2 text-muted'
          )}
        >
          {badge}
        </span>
      )}
    </button>
  )
}

export function Sidebar() {
  const { state, sync, syncing } = useHub()
  const now = Date.now()
  const week = now + 7 * 24 * 3600_000

  const dueSoon = state.items.filter((i) => {
    if (isItemDone(i, state)) return false
    const t = new Date(i.due).getTime()
    return t < week // includes overdue
  }).length
  const newGrades = state.grades.filter((g) => !state.user.read[g.id]).length
  const unreadInbox =
    state.emails.filter((e) => e.important && !state.user.read[e.id]).length +
    state.slack.filter((s) => s.mention && !state.user.read[s.id]).length +
    (state.piazza ?? []).filter((p) => (p.instructor || p.pinned) && !state.user.read[p.id]).length

  const lastSync = state.sources
    .map((s) => s.lastSync)
    .filter(Boolean)
    .sort()
    .pop()

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-panel/60">
      <div className="drag flex h-10 items-center gap-2.5 px-5">
        <div className="flex h-6 w-6 items-center justify-center rounded-md bg-accent font-serif text-[13px] font-bold text-accent-fg">
          L
        </div>
        <span className="font-serif text-[15px] font-semibold">LUMS Hub</span>
      </div>

      <nav className="mt-4 flex-1 space-y-1 px-3">
        <NavItem to="/today" icon={<Home size={17} />} label="Today" />
        <NavItem to="/deadlines" icon={<ListChecks size={17} />} label="Deadlines" badge={dueSoon} />
        <NavItem to="/calendar" icon={<CalendarDays size={17} />} label="Calendar" />
        <NavItem to="/courses" icon={<BookOpen size={17} />} label="Courses" />
        <NavItem to="/grades" icon={<GraduationCap size={17} />} label="Grades" badge={newGrades} />
        <NavItem to="/inbox" icon={<Inbox size={17} />} label="Inbox" badge={unreadInbox} />

        <div className="px-3 pt-6 pb-2 text-xs font-medium text-muted">Courses</div>
        {state.courses.map((c) => (
          <CourseNav key={c.id} id={c.id} code={c.code} color={c.color} />
        ))}
        {state.courses.length === 0 && <p className="px-3 text-xs text-muted">No courses yet</p>}
      </nav>

      <div className="space-y-1 border-t border-line p-3">
        <button
          onClick={sync}
          className="flex h-9 w-full items-center gap-3 rounded-lg px-3 text-xs text-muted transition hover:bg-panel-2 hover:text-fg"
        >
          <RefreshCw size={15} className={cn(syncing && 'spin')} />
          <span className="flex-1 text-left">
            {syncing ? 'Syncing…' : lastSync ? `Synced ${relative(lastSync)}` : 'Sync now'}
          </span>
        </button>
        <NavItem to="/settings" icon={<SettingsIcon size={17} />} label="Settings" />
      </div>
    </aside>
  )
}

function CourseNav({ id, code, color }: { id: string; code: string; color: string }) {
  const { route, navigate } = useHub()
  const to = `/courses/${id}` as Route
  const active = route === to
  return (
    <button
      onClick={() => navigate(to)}
      className={cn(
        'flex h-8 w-full items-center gap-3 rounded-lg px-3 text-[13px] transition',
        active ? 'bg-panel-2 font-medium text-fg' : 'text-muted hover:bg-panel-2 hover:text-fg'
      )}
    >
      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
      {code}
    </button>
  )
}
