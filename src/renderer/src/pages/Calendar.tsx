import { useMemo, useState } from 'react'
import { addDays, format, isSameDay, isToday, startOfWeek } from 'date-fns'
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Clock, MapPin } from 'lucide-react'
import { formatLocalYmd, isSessionActiveOnDate } from '@shared/zambeelParser'
import { useHub } from '@/store'
import { Button, Card, EmptyState, PageHeader } from '@/components/ui'
import { DeadlineRow } from '@/components/DeadlineRow'
import { TimetableDialog } from '@/components/TimetableDialog'
import { cn, fmtClock, isItemDone, minutesOf, TYPE_LABEL } from '@/lib/utils'

const START_HOUR = 8
const END_HOUR = 20
const HOUR_PX = 58

interface Block {
  id: string
  title: string
  courseName?: string
  sub?: string
  location?: string
  startMin: number
  endMin: number
  color: string
  kind: 'class' | 'event'
  term?: string
}

interface PositionedBlock extends Block {
  col: number
  numCols: number
}

function layoutBlocks(blocks: Block[]): PositionedBlock[] {
  const sorted = [...blocks].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin)
  const out: PositionedBlock[] = []
  let i = 0
  while (i < sorted.length) {
    const cluster: Block[] = [sorted[i]]
    let clusterMaxEnd = Math.max(sorted[i].endMin, sorted[i].startMin + 20)
    let j = i + 1
    while (j < sorted.length && sorted[j].startMin < clusterMaxEnd) {
      cluster.push(sorted[j])
      clusterMaxEnd = Math.max(clusterMaxEnd, sorted[j].endMin, sorted[j].startMin + 20)
      j++
    }

    const colEnds: number[] = []
    const assignedCols: number[] = []
    for (const b of cluster) {
      const effEnd = Math.max(b.endMin, b.startMin + 20)
      let cIdx = colEnds.findIndex((endMin) => endMin <= b.startMin)
      if (cIdx === -1) {
        cIdx = colEnds.length
        colEnds.push(effEnd)
      } else {
        colEnds[cIdx] = effEnd
      }
      assignedCols.push(cIdx)
    }

    const numCols = Math.max(1, colEnds.length)
    for (let k = 0; k < cluster.length; k++) {
      out.push({ ...cluster[k], col: assignedCols[k], numCols })
    }
    i = j
  }
  return out
}

export function CalendarPage() {
  const { state, course } = useHub()
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date(), { weekStartsOn: 1 }))
  const [selectedDay, setSelectedDay] = useState(() => new Date())
  const [editingTimetable, setEditingTimetable] = useState(false)
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart])
  const now = new Date()
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const defaultTerm = state.zambeelSummary?.termName

  const blocksFor = (day: Date): PositionedBlock[] => {
    const blocks: Block[] = []
    for (const s of state.sessions.filter((s) => isSessionActiveOnDate(s, day, state.items, defaultTerm))) {
      const c = course(s.courseId)
      blocks.push({
        id: s.id + day.toDateString(),
        title: c?.code ?? 'Class',
        courseName: c?.name,
        sub: [s.kind && s.kind !== 'lecture' ? s.kind : '', s.location].filter(Boolean).join(' · '),
        location: s.location,
        startMin: minutesOf(s.start),
        endMin: minutesOf(s.end),
        color: c?.color ?? 'var(--accent)',
        kind: 'class',
        term: s.term ?? c?.term
      })
    }
    for (const e of state.events) {
      const st = new Date(e.start)
      if (!isSameDay(st, day)) continue
      const en = new Date(e.end)
      blocks.push({
        id: e.id,
        title: e.title,
        sub: e.location,
        location: e.location,
        startMin: st.getHours() * 60 + st.getMinutes(),
        endMin: en.getHours() * 60 + en.getMinutes(),
        color: course(e.courseId)?.color ?? 'var(--muted)',
        kind: 'event'
      })
    }
    return layoutBlocks(blocks)
  }

  const deadlinesFor = (day: Date) =>
    state.items
      .filter((i) => isSameDay(new Date(i.due), day))
      .sort((a, b) => a.due.localeCompare(b.due))

  const jumpWeek = (deltaDays: number) => {
    const nextStart = addDays(weekStart, deltaDays)
    setWeekStart(nextStart)
    setSelectedDay(addDays(selectedDay, deltaDays))
  }

  const jumpToday = () => {
    const today = new Date()
    setWeekStart(startOfWeek(today, { weekStartsOn: 1 }))
    setSelectedDay(today)
  }

  const hours = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i)
  const maxDeadlines = Math.max(1, ...days.map((d) => deadlinesFor(d).length))

  const activeMobileBlocks = blocksFor(selectedDay)
  const activeMobileDeadlines = deadlinesFor(selectedDay)

  const weekBlocksFlat = days.flatMap((d) => blocksFor(d))
  const weekClassTerm = weekBlocksFlat.find((b) => b.kind === 'class' && b.term)?.term
  const hasExamThisWeek =
    weekBlocksFlat.some((b) => b.kind === 'event' && /final\s+exam/i.test(b.title)) ||
    days.some((d) => deadlinesFor(d).some((i) => i.type === 'exam' && /final/i.test(i.title)))

  const weekEndYmd = formatLocalYmd(days[6])
  const nextUpcomingSession =
    weekBlocksFlat.length === 0
      ? state.sessions
          .filter((s) => s.startDate && s.startDate > weekEndYmd)
          .sort((a, b) => a.startDate!.localeCompare(b.startDate!))[0]
      : undefined

  const jumpToDateYmd = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number)
    const dt = new Date(y, (m || 1) - 1, d || 1)
    setWeekStart(startOfWeek(dt, { weekStartsOn: 1 }))
    setSelectedDay(dt)
  }

  const subtitleRange = `${format(days[0], 'd MMM')} – ${format(days[6], 'd MMM yyyy')}`
  const subtitleSuffix = weekClassTerm
    ? ` · ${weekClassTerm}`
    : hasExamThisWeek
      ? ' · Final Exams'
      : ''

  return (
    <>
      <PageHeader
        title="Schedule"
        subtitle={`${subtitleRange}${subtitleSuffix}`}
        actions={
          <>
            <Button variant="default" size="sm" onClick={() => setEditingTimetable(true)}>
              <CalendarPlus size={14} /> Edit timetable
            </Button>
            <Button variant="default" size="sm" onClick={jumpToday}>
              Today
            </Button>
            <div className="flex items-center gap-0.5 rounded-full border border-line bg-panel p-0.5">
              <button
                onClick={() => jumpWeek(-7)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-panel-2 hover:text-fg"
                aria-label="Previous week"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                onClick={() => jumpWeek(7)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-panel-2 hover:text-fg"
                aria-label="Next week"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </>
        }
      />

      {nextUpcomingSession?.startDate && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-line bg-panel px-4 py-2.5 text-xs">
          <span className="text-muted">
            No regular classes this week ·{' '}
            <span className="font-semibold text-fg">
              {nextUpcomingSession.term ?? 'Next semester'} starts{' '}
              {format(
                new Date(
                  Number(nextUpcomingSession.startDate.slice(0, 4)),
                  Number(nextUpcomingSession.startDate.slice(5, 7)) - 1,
                  Number(nextUpcomingSession.startDate.slice(8, 10))
                ),
                'EEE, d MMM yyyy'
              )}
            </span>
          </span>
          <Button size="sm" variant="default" onClick={() => jumpToDateYmd(nextUpcomingSession.startDate!)}>
            Jump to start →
          </Button>
        </div>
      )}

      {/* ==================== MOBILE NATIVE DAY AGENDA VIEW ==================== */}
      <div className="space-y-4 md:hidden">
        {/* 7-day pill selector */}
        <Card className="p-2">
          <div className="grid grid-cols-7 gap-1">
            {days.map((d) => {
              const selected = isSameDay(d, selectedDay)
              const today = isToday(d)
              const hasBlocks = blocksFor(d).length > 0
              const hasDue = deadlinesFor(d).length > 0
              return (
                <button
                  key={d.toISOString()}
                  onClick={() => setSelectedDay(d)}
                  className={cn(
                    'flex flex-col items-center rounded-2xl py-2.5 transition-all active:scale-95',
                    selected
                      ? 'bg-accent text-accent-fg shadow-xs'
                      : today
                        ? 'bg-accent-soft text-accent'
                        : 'text-muted hover:bg-panel-2'
                  )}
                >
                  <span className="text-[10px] font-semibold uppercase">{format(d, 'EEE')}</span>
                  <span className="mt-1 text-sm font-bold">{format(d, 'd')}</span>
                  <div className="mt-1 flex h-1.5 items-center gap-0.5">
                    {hasBlocks && (
                      <span
                        className={cn('h-1.5 w-1.5 rounded-full', selected ? 'bg-accent-fg' : 'bg-accent')}
                      />
                    )}
                    {hasDue && (
                      <span
                        className={cn('h-1.5 w-1.5 rounded-full', selected ? 'bg-accent-fg/80' : 'bg-danger')}
                      />
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        </Card>

        <div className="px-1 text-sm font-bold text-fg">
          {isToday(selectedDay) ? `Today · ${format(selectedDay, 'EEEE, d MMM')}` : format(selectedDay, 'EEEE, d MMMM')}
        </div>

        {/* Selected day's deadlines */}
        {activeMobileDeadlines.length > 0 && (
          <Card>
            <div className="px-4 pt-3.5 pb-2 text-xs font-bold tracking-wide text-danger uppercase">
              Due this day ({activeMobileDeadlines.length})
            </div>
            <div className="divide-y divide-line border-t border-line">
              {activeMobileDeadlines.map((i) => (
                <DeadlineRow key={i.id} item={i} compact />
              ))}
            </div>
          </Card>
        )}

        {/* Selected day's classes & events */}
        <Card className="p-4">
          {activeMobileBlocks.length > 0 ? (
            <div className="space-y-3">
              {activeMobileBlocks.map((b) => {
                const startStr = fmtClock(`${Math.floor(b.startMin / 60)}:${b.startMin % 60}`)
                const endStr = fmtClock(`${Math.floor(b.endMin / 60)}:${b.endMin % 60}`)
                const live = isToday(selectedDay) && b.startMin <= nowMin && nowMin < b.endMin
                return (
                  <div
                    key={b.id}
                    className={cn(
                      'flex gap-3.5 rounded-2xl border p-3.5',
                      live ? 'border-accent/40 bg-accent-soft' : 'border-line bg-panel-2/40'
                    )}
                  >
                    <div className="w-1.5 shrink-0 rounded-full" style={{ backgroundColor: b.color }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-fg">{b.title}</span>
                        {live && (
                          <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold text-accent-fg">
                            Live now
                          </span>
                        )}
                      </div>
                      {b.courseName && <div className="mt-0.5 text-xs text-muted">{b.courseName}</div>}
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted">
                        <span className="inline-flex items-center gap-1 font-medium text-fg/80">
                          <Clock size={12} /> {startStr} – {endStr}
                        </span>
                        {b.location && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin size={12} /> {b.location}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <EmptyState
              icon={<CalendarDays size={20} />}
              title="No classes on this day"
              hint="Tap another day above, or tap 'Edit timetable' to add your weekly slots."
            />
          )}
        </Card>
      </div>

      {/* ==================== DESKTOP 7-DAY WEEK GRID ==================== */}
      <div className="hidden md:block">
        <Card className="overflow-hidden">
          <div className="grid grid-cols-[60px_repeat(7,minmax(0,1fr))] border-b border-line">
            <div />
            {days.map((d) => (
              <div key={d.toISOString()} className={cn('border-l border-line px-2 py-3 text-center', isToday(d) && 'bg-accent-soft/60')}>
                <div className="text-xs font-medium text-muted">{format(d, 'EEE')}</div>
                <div
                  className={cn(
                    'mx-auto mt-1 flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold',
                    isToday(d) ? 'bg-accent text-accent-fg shadow-xs' : 'text-fg'
                  )}
                >
                  {format(d, 'd')}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-[60px_repeat(7,minmax(0,1fr))] border-b border-line bg-panel-2/40">
            <div className="flex items-start justify-end px-2.5 pt-2.5 text-[11px] font-semibold text-muted">Due</div>
            {days.map((d) => (
              <div
                key={d.toISOString()}
                className="space-y-1 border-l border-line p-1.5"
                style={{ minHeight: Math.min(maxDeadlines, 4) * 26 + 12 }}
              >
                {deadlinesFor(d).map((i) => {
                  const c = course(i.courseId)
                  const done = isItemDone(i, state)
                  return (
                    <div
                      key={i.id}
                      title={`${c?.code ?? ''} ${i.title} · ${TYPE_LABEL[i.type]} · ${format(new Date(i.due), 'h:mm a')}`}
                      className={cn('truncate rounded-lg px-2 py-1 text-[11px] font-semibold', done && 'line-through opacity-50')}
                      style={{ backgroundColor: (c?.color ?? 'var(--accent)') + '22', color: c?.color ?? 'var(--accent)' }}
                    >
                      {i.title}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-[60px_repeat(7,minmax(0,1fr))]">
            <div className="relative" style={{ height: hours.length * HOUR_PX }}>
              {hours.map((h, idx) => (
                <div key={h} className="absolute right-2.5 -translate-y-1/2 text-[10px] font-medium text-muted" style={{ top: idx * HOUR_PX }}>
                  {idx === 0 ? '' : format(new Date(2000, 0, 1, h), 'h a')}
                </div>
              ))}
            </div>
            {days.map((d) => (
              <div key={d.toISOString()} className={cn('relative border-l border-line', isToday(d) && 'bg-accent-soft/25')} style={{ height: hours.length * HOUR_PX }}>
                {hours.map((h, idx) => (
                  <div key={h} className="absolute inset-x-0 border-t border-line/60" style={{ top: idx * HOUR_PX }} />
                ))}
                {blocksFor(d).map((b) => {
                  const top = ((b.startMin - START_HOUR * 60) / 60) * HOUR_PX
                  const height = Math.max(24, ((b.endMin - b.startMin) / 60) * HOUR_PX - 3)
                  if (top + height < 0 || top > hours.length * HOUR_PX) return null
                  const leftPct = (b.col / b.numCols) * 100
                  const widthPct = (1 / b.numCols) * 100
                  return (
                    <div
                      key={b.id}
                      className={cn(
                        'absolute overflow-hidden rounded-xl px-2 py-1.5 text-[11px] leading-tight',
                        b.kind === 'event' && 'border border-dashed'
                      )}
                      style={{
                        top: Math.max(0, top),
                        height,
                        left: `calc(${leftPct}% + 3px)`,
                        width: `calc(${widthPct}% - 6px)`,
                        backgroundColor: b.color + (b.kind === 'class' ? '20' : '14'),
                        borderColor: b.color,
                        borderLeft: `3px solid ${b.color}`
                      }}
                      title={`${b.title}${b.sub ? ' · ' + b.sub : ''}`}
                    >
                      <div className="truncate font-bold" style={{ color: b.color }}>
                        {b.title}
                      </div>
                      {height > 34 && (
                        <div className="truncate text-muted">
                          {fmtClock(`${Math.floor(b.startMin / 60)}:${b.startMin % 60}`)}
                          {b.sub ? ` · ${b.sub}` : ''}
                        </div>
                      )}
                    </div>
                  )
                })}
                {isToday(d) && nowMin >= START_HOUR * 60 && nowMin <= END_HOUR * 60 && (
                  <div className="absolute inset-x-0 z-10 flex items-center" style={{ top: ((nowMin - START_HOUR * 60) / 60) * HOUR_PX }}>
                    <span className="-ml-1 h-2.5 w-2.5 rounded-full bg-danger shadow-xs" />
                    <span className="h-[1.5px] flex-1 bg-danger" />
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>

        <div className="mt-4 flex items-center gap-5 text-xs text-muted">
          <span className="flex items-center gap-2">
            <span className="h-3 w-3 rounded bg-accent/25" style={{ borderLeft: '3px solid var(--accent)' }} /> Class
          </span>
          <span className="flex items-center gap-2">
            <span className="h-3 w-3 rounded border border-dashed border-muted" /> Event
          </span>
          <span className="flex items-center gap-2">
            <span className="h-3 w-5 rounded bg-warn/25" /> Deadline
          </span>
        </div>
      </div>

      {editingTimetable && <TimetableDialog onClose={() => setEditingTimetable(false)} />}
    </>
  )
}
