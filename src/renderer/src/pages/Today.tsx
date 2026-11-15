import type { ReactNode } from 'react'
import { format } from 'date-fns'
import {
  AlarmClock,
  ArrowRight,
  BellRing,
  Clock,
  GraduationCap,
  Hash,
  Mail,
  Megaphone,
  MessageSquare,
  MapPin,
  PartyPopper
} from 'lucide-react'
import type { ClassSession } from '@shared/types'
import { useHub } from '@/store'
import { Card, CourseTag, EmptyState, SectionHeader, UnreadDot } from '@/components/ui'
import { DeadlineRow } from '@/components/DeadlineRow'
import { cn, feedTime, fmtClock, greeting, isItemDone, minutesOf, pct } from '@/lib/utils'

function Stat({
  label,
  value,
  icon,
  tone,
  onClick
}: {
  label: string
  value: number
  icon: ReactNode
  tone: string
  onClick: () => void
}) {
  return (
    <Card onClick={onClick} className="px-5 py-4">
      <div className="flex items-center gap-2 text-xs text-muted">
        <span className={cn('opacity-80', tone)}>{icon}</span>
        {label}
      </div>
      <div className="mt-2 font-serif text-3xl leading-none font-semibold">{value}</div>
    </Card>
  )
}

export function TodayPage() {
  const { state, navigate, course, markRead } = useHub()
  const now = new Date()
  const weekAhead = now.getTime() + 7 * 24 * 3600_000

  const upcoming = state.items
    .filter((i) => !isItemDone(i, state) && new Date(i.due).getTime() < weekAhead)
    .sort((a, b) => a.due.localeCompare(b.due))
  const dueToday = upcoming.filter((i) => new Date(i.due).getTime() - now.getTime() < 24 * 3600_000).length

  const newGrades = state.grades
    .filter((g) => !state.user.read[g.id])
    .sort((a, b) => b.releasedAt.localeCompare(a.releasedAt))
  const recentGrades = [...state.grades].sort((a, b) => b.releasedAt.localeCompare(a.releasedAt)).slice(0, 4)

  const importantEmails = state.emails
    .filter((e) => e.important)
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
  const mentions = state.slack.filter((s) => s.mention).sort((a, b) => b.postedAt.localeCompare(a.postedAt))
  const importantPiazza = (state.piazza ?? [])
    .filter((p) => p.instructor || p.pinned)
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
  const unreadInbox =
    importantEmails.filter((e) => !state.user.read[e.id]).length +
    mentions.filter((m) => !state.user.read[m.id]).length +
    importantPiazza.filter((p) => !state.user.read[p.id]).length

  const announcements = [...state.announcements].sort((a, b) => b.postedAt.localeCompare(a.postedAt)).slice(0, 4)

  // Today's classes, or the next day that has classes
  let dayOffset = 0
  let classes: ClassSession[] = []
  const nowMin = now.getHours() * 60 + now.getMinutes()
  for (let i = 0; i < 7; i++) {
    const day = (now.getDay() + i) % 7
    const list = state.sessions
      .filter((s) => s.day === day && (i > 0 || minutesOf(s.end) > nowMin))
      .sort((a, b) => a.start.localeCompare(b.start))
    if (list.length) {
      dayOffset = i
      classes = list
      break
    }
  }
  const classDay = new Date(now.getTime() + dayOffset * 24 * 3600_000)
  const classTitle = dayOffset === 0 ? "Today's classes" : dayOffset === 1 ? "Tomorrow's classes" : `${format(classDay, 'EEEE')}'s classes`

  const inboxFeed = [
    ...importantEmails.slice(0, 4).map((e) => ({
      id: e.id,
      icon: <Mail size={14} />,
      who: e.fromName,
      text: e.subject,
      time: e.receivedAt,
      courseId: e.courseId
    })),
    ...mentions.slice(0, 3).map((m) => ({
      id: m.id,
      icon: <Hash size={14} />,
      who: `${m.author} · ${m.channel}`,
      text: m.text,
      time: m.postedAt,
      courseId: m.courseId
    })),
    ...importantPiazza.slice(0, 3).map((p) => ({
      id: p.id,
      icon: <MessageSquare size={14} />,
      who: `Piazza · ${p.className}`,
      text: p.subject,
      time: p.postedAt,
      courseId: p.courseId
    }))
  ]
    .sort((a, b) => b.time.localeCompare(a.time))
    .slice(0, 5)

  const name = state.settings.userName.trim().split(' ')[0]

  return (
    <>
      <div className="mb-6 flex items-end justify-between">
        <div>
          <p className="text-sm text-muted">{format(now, 'EEEE, d MMMM')}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">
            {greeting(now)}
            {name ? `, ${name}` : ''}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {dueToday > 0
              ? `You have ${dueToday} deadline${dueToday === 1 ? '' : 's'} in the next 24 hours.`
              : upcoming.length > 0
                ? `Nothing due in the next 24 hours. ${upcoming.length} coming up this week.`
                : "You're all caught up. Nice work!"}
          </p>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat label="Due in 24 hours" value={dueToday} icon={<AlarmClock size={14} />} tone="text-danger" onClick={() => navigate('/deadlines')} />
        <Stat label="Due this week" value={upcoming.length} icon={<Clock size={14} />} tone="text-warn" onClick={() => navigate('/deadlines')} />
        <Stat label="New grades" value={newGrades.length} icon={<GraduationCap size={14} />} tone="text-ok" onClick={() => navigate('/grades')} />
        <Stat label="Unread important" value={unreadInbox} icon={<BellRing size={14} />} tone="text-info" onClick={() => navigate('/inbox')} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left column */}
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <SectionHeader
              title="Up next"
              icon={<AlarmClock size={15} />}
              count={upcoming.length}
              action={
                <button onClick={() => navigate('/deadlines')} className="flex items-center gap-1 text-xs text-muted hover:text-fg">
                  All deadlines <ArrowRight size={13} />
                </button>
              }
            />
            <div className="divide-y divide-line border-t border-line">
              {upcoming.slice(0, 7).map((i) => (
                <DeadlineRow key={i.id} item={i} compact />
              ))}
              {upcoming.length === 0 && (
                <EmptyState icon={<PartyPopper size={20} />} title="Nothing due this week" hint="Enjoy it, or add a to-do of your own from the Deadlines page." />
              )}
            </div>
          </Card>

          <Card>
            <SectionHeader title="Announcements" icon={<Megaphone size={15} />} />
            <div className="divide-y divide-line border-t border-line">
              {announcements.map((a) => {
                const unread = !state.user.read[a.id]
                return (
                  <div
                    key={a.id}
                    className="flex cursor-default gap-3 px-5 py-3.5 hover:bg-panel-2/60"
                    onMouseEnter={() => unread && markRead([a.id])}
                  >
                    <div className="pt-1.5">
                      <UnreadDot show={unread} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <CourseTag course={course(a.courseId)} />
                        <span className="truncate text-sm font-medium">{a.title}</span>
                        <span className="ml-auto shrink-0 text-[11px] text-muted">{feedTime(a.postedAt)}</span>
                      </div>
                      <p className="selectable mt-1 line-clamp-2 text-xs leading-relaxed text-muted">{a.body}</p>
                    </div>
                  </div>
                )
              })}
              {announcements.length === 0 && <EmptyState icon={<Megaphone size={20} />} title="No announcements yet" />}
            </div>
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-6">
          <Card>
            <SectionHeader
              title={classTitle}
              icon={<Clock size={15} />}
              action={
                <button onClick={() => navigate('/calendar')} className="text-xs text-muted hover:text-fg">
                  Week
                </button>
              }
            />
            <div className="space-y-2 px-4 pb-4">
              {classes.map((s) => {
                const c = course(s.courseId)
                const live = dayOffset === 0 && minutesOf(s.start) <= nowMin && nowMin < minutesOf(s.end)
                return (
                  <div
                    key={s.id}
                    className={cn('flex gap-3 rounded-xl border p-3', live ? 'border-accent/60 bg-accent/10' : 'border-line bg-panel-2/50')}
                  >
                    <div className="w-1 rounded-full" style={{ backgroundColor: c?.color }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium">{c?.code}</span>
                        {live && <span className="text-[11px] font-medium text-accent">Now</span>}
                      </div>
                      <div className="truncate text-xs text-muted">{c?.name}</div>
                      <div className="mt-1.5 flex items-center gap-3 text-[11px] text-muted">
                        <span>
                          {fmtClock(s.start)} – {fmtClock(s.end)}
                        </span>
                        {s.location && (
                          <span className="flex items-center gap-1">
                            <MapPin size={11} />
                            {s.location}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
              {classes.length === 0 && <EmptyState icon={<Clock size={20} />} title="No classes found" hint="Your timetable will be imported from Zambeel." />}
            </div>
          </Card>

          <Card>
            <SectionHeader
              title="Recent grades"
              icon={<GraduationCap size={15} />}
              action={
                <button onClick={() => navigate('/grades')} className="text-xs text-muted hover:text-fg">
                  All
                </button>
              }
            />
            <div className="space-y-1 px-2 pb-3">
              {recentGrades.map((g) => {
                const p = pct(g.score, g.max)
                const unread = !state.user.read[g.id]
                return (
                  <div key={g.id} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-panel-2/60">
                    <UnreadDot show={unread} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm">{g.title}</div>
                      <CourseTag course={course(g.courseId)} className="mt-0.5" />
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-semibold">
                        {g.score ?? '–'}
                        <span className="text-muted">/{g.max}</span>
                      </div>
                      {p !== null && (
                        <div className={cn('text-[11px]', p >= 80 ? 'text-ok' : p >= 60 ? 'text-warn' : 'text-danger')}>
                          {p.toFixed(0)}%
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
              {recentGrades.length === 0 && <EmptyState icon={<GraduationCap size={20} />} title="No grades yet" />}
            </div>
          </Card>

          <Card>
            <SectionHeader
              title="Inbox highlights"
              icon={<Mail size={15} />}
              action={
                <button onClick={() => navigate('/inbox')} className="text-xs text-muted hover:text-fg">
                  Open
                </button>
              }
            />
            <div className="space-y-1 px-2 pb-3">
              {inboxFeed.map((f) => (
                <div key={f.id} className="flex gap-3 rounded-lg px-3 py-2 hover:bg-panel-2/60">
                  <span className="mt-0.5 text-muted">{f.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={cn('truncate text-xs', !state.user.read[f.id] ? 'font-semibold' : 'text-muted')}>{f.who}</span>
                      <span className="ml-auto shrink-0 text-[10px] text-muted">{feedTime(f.time)}</span>
                    </div>
                    <div className="truncate text-sm">{f.text}</div>
                  </div>
                </div>
              ))}
              {inboxFeed.length === 0 && <EmptyState icon={<Mail size={20} />} title="Inbox is quiet" />}
            </div>
          </Card>
        </div>
      </div>
    </>
  )
}
