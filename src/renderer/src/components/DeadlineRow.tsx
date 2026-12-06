import { useState, type ReactNode } from 'react'
import { format } from 'date-fns'
import { ArrowRight, Check, ChevronDown, ExternalLink, Link2, Paperclip, Pencil, Sparkles, Trash2, X } from 'lucide-react'
import type { DeadlineItem } from '@shared/types'
import { useHub } from '@/store'
import { cn, dueLabel, isItemDone, relative, TYPE_LABEL, urgencyOf } from '@/lib/utils'

function toLocalDateTimeInput(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function renderRichInstructions(text: string): ReactNode[] {
  const urlRe = /(https?:\/\/[^\s<>"')]+)/gi
  const parts = text.split(urlRe)
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      const clean = part.replace(/[.,;:]+$/, '')
      const trailing = part.slice(clean.length)
      return (
        <span key={idx}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              window.hub.openExternal(clean)
            }}
            className="inline text-left font-medium break-all text-link underline underline-offset-2 hover:opacity-80"
          >
            {clean}
          </button>
          {trailing}
        </span>
      )
    }
    return <span key={idx}>{part}</span>
  })
}

export function DeadlineRow({ item, compact = false }: { item: DeadlineItem; compact?: boolean }) {
  const { state, course, setDone, deleteTodo, reviewProseItem } = useHub()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState(item.title)
  const [editDue, setEditDue] = useState(() => toLocalDateTimeInput(item.due))

  const c = course(item.courseId)
  const done = isItemDone(item, state)
  const urgency = item.isReference ? (done ? 'done' : 'later') : urgencyOf(item, state)
  const isConfirmedProse = !!state.user.confirmedProse?.[item.id]

  const prevMs = item.previousDue ? new Date(item.previousDue).getTime() : NaN
  const curMs = new Date(item.due).getTime()
  const hasDueShift = !Number.isNaN(prevMs) && !Number.isNaN(curMs) && Math.abs(curMs - prevMs) >= 15 * 60_000
  const shiftedLater = hasDueShift && curMs > prevMs

  const extraLinks = item.links ?? []
  const hasExpandableContent = !!(
    item.description ||
    extraLinks.length > 0 ||
    item.url ||
    item.source === 'manual' ||
    item.autoDetected
  )

  const dueColor =
    urgency === 'overdue' || urgency === 'critical'
      ? 'text-danger font-medium'
      : urgency === 'soon'
        ? 'text-warn font-medium'
        : urgency === 'done'
          ? 'text-ok'
          : 'text-muted'

  const startEdit = (e: React.MouseEvent) => {
    e.stopPropagation()
    setEditTitle(item.title)
    setEditDue(toLocalDateTimeInput(item.due))
    setEditing(true)
    setOpen(true)
  }

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const parsedDue = editDue ? new Date(editDue) : null
    await reviewProseItem(item.id, 'edit', {
      title: editTitle.trim() || item.title,
      due: parsedDue && !Number.isNaN(parsedDue.getTime()) ? parsedDue.toISOString() : item.due
    })
    setEditing(false)
  }

  return (
    <div className={cn('px-4 py-3 transition-colors hover:bg-panel-2/40 sm:px-5', done && 'opacity-50')}>
      <div className="flex items-start gap-3">
        <button
          onClick={() => !item.submitted && setDone(item.id, !state.user.done[item.id])}
          title={item.submitted ? 'Submitted on LMS' : done ? 'Mark incomplete' : 'Mark complete'}
          className={cn(
            'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-all active:scale-90',
            done ? 'border-ok bg-ok text-white' : 'border-muted/50 bg-panel hover:border-fg'
          )}
        >
          {done && <Check size={11} strokeWidth={3} />}
        </button>

        <div className="min-w-0 flex-1 cursor-pointer" onClick={() => setOpen((o) => !o)}>
          <div className="flex items-baseline justify-between gap-3">
            <span className={cn('text-[13.5px] leading-snug font-medium text-fg', done && 'line-through')}>
              {item.title}
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className={cn('text-xs whitespace-nowrap tabular-nums', dueColor)}>
                {urgency === 'done' ? 'Done' : relative(item.due)}
              </span>
              {hasExpandableContent && (
                <ChevronDown
                  size={13}
                  className={cn('text-muted/70 transition-transform duration-150', open && 'rotate-180 text-fg')}
                />
              )}
            </span>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            {c && (
              <span className="inline-flex items-center gap-1.5 font-medium text-fg/80">
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: c.color }} />
                {c.code}
              </span>
            )}
            {!compact && <span>· {item.isReference ? 'Reference' : TYPE_LABEL[item.type]}</span>}
            {hasDueShift && !done && (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold',
                  shiftedLater ? 'bg-ok/12 text-ok' : 'bg-warn/14 text-warn'
                )}
                title={`Was ${dueLabel(item.previousDue!)}`}
              >
                {shiftedLater ? 'Extended' : 'Moved'} <ArrowRight size={9} /> was {format(new Date(prevMs), 'd MMM')}
              </span>
            )}
            {item.autoDetected && (
              <span className="inline-flex items-center gap-1 rounded-md bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">
                <Sparkles size={9} /> via {item.autoDetected}
                {isConfirmedProse ? ' ✓' : ''}
              </span>
            )}
            {extraLinks.length > 0 && !open && (
              <span className="inline-flex items-center gap-1 text-[10.5px] text-link">
                <Link2 size={10} /> {extraLinks.length} {extraLinks.length === 1 ? 'link' : 'links'}
              </span>
            )}
            {item.submitted && <span className="text-ok">· Submitted</span>}
            <span className="ml-auto text-[11px] text-muted/80">{dueLabel(item.due)}</span>
          </div>

          {/* 1-tap inline review strip for unconfirmed auto-detected prose items */}
          {item.autoDetected && !isConfirmedProse && !done && !editing && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
              <span className="mr-0.5 text-[10.5px] text-muted">Auto-detected:</span>
              <button
                type="button"
                onClick={() => reviewProseItem(item.id, 'confirm')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-ok/30 bg-ok/10 px-2 text-[11px] font-medium text-ok transition hover:bg-ok/18 active:scale-95"
              >
                <Check size={10} /> Keep
              </button>
              <button
                type="button"
                onClick={startEdit}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-panel px-2 text-[11px] font-medium text-muted transition hover:bg-panel-2 hover:text-fg active:scale-95"
              >
                <Pencil size={10} /> Edit
              </button>
              <button
                type="button"
                onClick={() => reviewProseItem(item.id, 'dismiss')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-panel px-2 text-[11px] font-medium text-muted transition hover:border-danger/30 hover:bg-danger/10 hover:text-danger active:scale-95"
              >
                <X size={10} /> Dismiss
              </button>
            </div>
          )}

          {editing && (
            <form
              onSubmit={saveEdit}
              onClick={(e) => e.stopPropagation()}
              className="mt-2.5 space-y-2 rounded-xl border border-line bg-panel-2/50 p-2.5 animate-in"
            >
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="Deadline title"
                className="h-8 w-full rounded-lg border border-line bg-panel px-2.5 text-xs text-fg outline-none focus:border-fg"
              />
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="datetime-local"
                  value={editDue}
                  onChange={(e) => setEditDue(e.target.value)}
                  className="h-8 rounded-lg border border-line bg-panel px-2.5 text-xs text-fg outline-none focus:border-fg"
                />
                <div className="ml-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="h-7 rounded-lg border border-line bg-panel px-2.5 text-xs text-muted hover:text-fg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="h-7 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg hover:opacity-92"
                  >
                    Save
                  </button>
                </div>
              </div>
            </form>
          )}

          {open && !editing && hasExpandableContent && (
            <div className="mt-2.5 space-y-2.5 border-t border-line pt-2.5 animate-in" onClick={(e) => e.stopPropagation()}>
              {item.description ? (
                <div className="selectable max-h-[380px] overflow-y-auto rounded-xl bg-panel-2/40 p-3 text-xs leading-relaxed whitespace-pre-line text-fg/90">
                  {renderRichInstructions(item.description)}
                </div>
              ) : (
                <p className="text-xs text-muted">No written instructions attached to this item.</p>
              )}

              {extraLinks.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {extraLinks.map((lk) => {
                    const isAttachment = lk.label.startsWith('Attachment ·')
                    return (
                      <button
                        key={lk.url}
                        type="button"
                        onClick={() => window.hub.openExternal(lk.url)}
                        title={lk.url}
                        className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-xs font-medium text-link transition hover:bg-panel-2 active:scale-95"
                      >
                        {isAttachment ? <Paperclip size={11} className="shrink-0" /> : <Link2 size={11} className="shrink-0" />}
                        <span className="truncate">{lk.label.replace(/^Attachment ·\s*/, '')}</span>
                      </button>
                    )
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {item.url && (
                  <button
                    type="button"
                    onClick={() => window.hub.openExternal(item.url!)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-xs font-medium text-fg hover:bg-panel-2 active:scale-95"
                  >
                    <ExternalLink size={11} /> Open source
                  </button>
                )}
                {item.autoDetected && (
                  <>
                    <button
                      type="button"
                      onClick={startEdit}
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-xs font-medium text-muted hover:bg-panel-2 hover:text-fg active:scale-95"
                    >
                      <Pencil size={11} /> Edit date
                    </button>
                    <button
                      type="button"
                      onClick={() => reviewProseItem(item.id, 'dismiss')}
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-xs font-medium text-muted hover:border-danger/30 hover:bg-danger/10 hover:text-danger active:scale-95"
                    >
                      <X size={11} /> Dismiss permanently
                    </button>
                  </>
                )}
                {item.source === 'manual' && (
                  <button
                    type="button"
                    onClick={() => deleteTodo(item.id)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-danger/25 px-2.5 text-xs font-medium text-danger hover:bg-danger/10 active:scale-95"
                  >
                    <Trash2 size={11} /> Delete
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
