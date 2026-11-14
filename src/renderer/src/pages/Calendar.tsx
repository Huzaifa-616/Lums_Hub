import { useMemo, useState } from 'react'
import { addDays, format, isSameDay, isToday, startOfWeek } from 'date-fns'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useHub } from '@/store'
import { Button, Card, PageHeader } from '@/components/ui'
import { cn, fmtClock, isItemDone, minutesOf, TYPE_LABEL } from '@/lib/utils'

const START_HOUR = 8
const END_HOUR = 20
const HOUR_PX = 56

interface Block {
  id: string
  title: string
  sub?: string
  startMin: number
  endMin: number
  color: string
  kind: 'class' | 'event'
}

export function CalendarPage() {
  const { state, course } = useHub()
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date(), { weekStartsOn: 1 }))
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart])
  const now = new Date()
  const nowMin = now.getHours() * 60 + now.getMinutes()

  const blocksFor = (day: Date): Block[] => {
    const blocks: Block[] = []
    for (const s of state.sessions.filter((s) => s.day === day.getDay())) {
      const c = course(s.courseId)
      blocks.push({
        id: s.id + day.toDateString(),
        title: c?.code ?? 'Class',
        sub: [s.kind && s.kind !== 'lecture' ? s.kind : '', s.location].filter(Boolean).join(' · '),
        startMin: minutesOf(s.start),
        endMin: minutesOf(s.end),
        color: c?.color ?? '#6366f1',
        kind: 'class'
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
        startMin: st.getHours() * 60 + st.getMinutes(),
        endMin: en.getHours() * 60 + en.getMinutes(),
        color: course(e.courseId)?.color ?? '#64748b',
        kind: 'event'
      })
    }
    return blocks
  }

  const deadlinesFor = (day: Date) =>
    state.items
      .filter((i) => isSameDay(new Date(i.due), day))
      .sort((a, b) => a.due.localeCompare(b.due))

  const hours = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i)
  const maxDeadlines = Math.max(1, ...days.map((d) => deadlinesFor(d).length))

  return (
    <>
      <PageHeader
        title="Calendar"
        subtitle={`${format(days[0], 'd MMM')} – ${format(days[6], 'd MMM yyyy')}`}
        actions={
          <>
            <Button variant="default" size="sm" onClick={() => setWeekStart(startOfWeek(new Date(), { weekStartsOn: 1 }))}>
              This week
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setWeekStart(addDays(weekStart, -7))}>
              <ChevronLeft size={16} />
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setWeekStart(addDays(weekStart, 7))}>
              <ChevronRight size={16} />
            </Button>
          </>
        }
      />

      <Card className="overflow-hidden">
        {/* Day headers */}
        <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-line">
          <div />
          {days.map((d) => (
            <div key={d.toISOString()} className={cn('border-l border-line px-2 py-3 text-center', isToday(d) && 'bg-accent/8')}>
              <div className="text-[11px] font-medium tracking-wide text-muted uppercase">{format(d, 'EEE')}</div>
              <div
                className={cn(
                  'mx-auto mt-1 flex h-7 w-7 items-center justify-center rounded-full text-sm font-semibold',
                  isToday(d) && 'bg-accent text-accent-fg'
                )}
              >
                {format(d, 'd')}
              </div>
            </div>
          ))}
        </div>

        {/* Deadlines strip */}
        <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-line bg-panel-2/40">
          <div className="flex items-start justify-end px-2 pt-2 text-[10px] font-medium text-muted uppercase">Due</div>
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
                    className={cn('truncate rounded-md px-1.5 py-1 text-[11px] font-medium', done && 'line-through opacity-50')}
                    style={{ backgroundColor: (c?.color ?? '#6366f1') + '26', color: c?.color ?? 'var(--accent)' }}
                  >
                    {i.type === 'exam' ? '📝 ' : ''}
                    {i.title}
                  </div>
                )
              })}
            </div>
          ))}
        </div>

        {/* Time grid */}
        <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))]">
          <div className="relative" style={{ height: hours.length * HOUR_PX }}>
            {hours.map((h, idx) => (
              <div key={h} className="absolute right-2 -translate-y-1/2 text-[10px] text-muted" style={{ top: idx * HOUR_PX }}>
                {idx === 0 ? '' : format(new Date(2000, 0, 1, h), 'h a')}
              </div>
            ))}
          </div>
          {days.map((d) => (
            <div key={d.toISOString()} className={cn('relative border-l border-line', isToday(d) && 'bg-accent/[0.04]')} style={{ height: hours.length * HOUR_PX }}>
              {hours.map((h, idx) => (
                <div key={h} className="absolute inset-x-0 border-t border-line/60" style={{ top: idx * HOUR_PX }} />
              ))}
              {blocksFor(d).map((b) => {
                const top = ((b.startMin - START_HOUR * 60) / 60) * HOUR_PX
                const height = Math.max(22, ((b.endMin - b.startMin) / 60) * HOUR_PX - 2)
                if (top + height < 0 || top > hours.length * HOUR_PX) return null
                return (
                  <div
                    key={b.id}
                    className={cn(
                      'absolute inset-x-1 overflow-hidden rounded-lg px-2 py-1 text-[11px] leading-tight',
                      b.kind === 'event' && 'border border-dashed'
                    )}
                    style={{
                      top: Math.max(0, top),
                      height,
                      backgroundColor: b.color + (b.kind === 'class' ? '2e' : '18'),
                      borderColor: b.color,
                      borderLeft: `3px solid ${b.color}`
                    }}
                    title={`${b.title}${b.sub ? ' · ' + b.sub : ''}`}
                  >
                    <div className="truncate font-semibold" style={{ color: b.color }}>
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
                  <span className="-ml-1 h-2 w-2 rounded-full bg-rose-500" />
                  <span className="h-px flex-1 bg-rose-500" />
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>

      <div className="mt-4 flex items-center gap-5 text-xs text-muted">
        <span className="flex items-center gap-2">
          <span className="h-3 w-3 rounded bg-indigo-500/30" style={{ borderLeft: '3px solid #6366f1' }} /> Class
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-3 rounded border border-dashed border-slate-400" /> Event
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-5 rounded bg-amber-500/25" /> Deadline
        </span>
      </div>
    </>
  )
}
