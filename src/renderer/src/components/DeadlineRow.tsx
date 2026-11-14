import { useState } from 'react'
import { Check, ExternalLink, Trash2 } from 'lucide-react'
import type { DeadlineItem } from '@shared/types'
import { useHub } from '@/store'
import { cn, dueLabel, isItemDone, relative, TYPE_LABEL, urgencyOf, URGENCY_STYLES } from '@/lib/utils'
import { CourseTag, SourceBadge } from './ui'

export function DeadlineRow({ item, compact = false }: { item: DeadlineItem; compact?: boolean }) {
  const { state, course, setDone, deleteTodo } = useHub()
  const [open, setOpen] = useState(false)
  const c = course(item.courseId)
  const done = isItemDone(item, state)
  const urgency = urgencyOf(item, state)
  const u = URGENCY_STYLES[urgency]

  return (
    <div
      className={cn(
        'group relative flex items-start gap-3 px-5 py-3 transition hover:bg-panel-2/60',
        done && 'opacity-55'
      )}
    >
      <span
        className="absolute top-3 bottom-3 left-0 w-[3px] rounded-r-full"
        style={{ backgroundColor: c?.color ?? 'var(--accent)' }}
      />
      <button
        onClick={() => !item.submitted && setDone(item.id, !state.user.done[item.id])}
        title={item.submitted ? 'Submitted on LMS' : done ? 'Mark as not done' : 'Mark as done'}
        className={cn(
          'mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border transition',
          done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-line hover:border-accent'
        )}
      >
        {done && <Check size={12} strokeWidth={3} />}
      </button>

      <div className="min-w-0 flex-1 cursor-pointer" onClick={() => setOpen((o) => !o)}>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn('truncate text-sm font-medium', done && 'line-through')}>{item.title}</span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <CourseTag course={c} />
          <span className="rounded-md bg-panel-2 px-1.5 py-0.5 text-[11px]">{TYPE_LABEL[item.type]}</span>
          {!compact && <SourceBadge source={item.source} />}
          {item.submitted && <span className="text-[11px] text-emerald-500">Submitted</span>}
        </div>
        {open && item.description && (
          <p className="selectable mt-2 text-xs leading-relaxed text-muted animate-in">{item.description}</p>
        )}
      </div>

      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', u.text, u.bg)}>
          {urgency === 'done' ? 'Done' : relative(item.due)}
        </span>
        <span className="text-[11px] text-muted">{dueLabel(item.due)}</span>
      </div>

      <div className="absolute top-1/2 right-[150px] hidden -translate-y-1/2 items-center gap-1 group-hover:flex">
        {item.url && (
          <button
            onClick={() => window.hub.openExternal(item.url!)}
            className="rounded-md p-1.5 text-muted hover:bg-panel hover:text-fg"
            title="Open"
          >
            <ExternalLink size={14} />
          </button>
        )}
        {item.source === 'manual' && (
          <button
            onClick={() => deleteTodo(item.id)}
            className="rounded-md p-1.5 text-muted hover:bg-panel hover:text-rose-500"
            title="Delete to-do"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
