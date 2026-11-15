import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { BookOpen, Calendar, Hash, Mail, MessageSquare, School, User } from 'lucide-react'
import type { Course, SourceId } from '@shared/types'
import { SOURCE_LABELS } from '@shared/types'
import { cn } from '@/lib/utils'

export function Card({
  children,
  className,
  onClick
}: {
  children: ReactNode
  className?: string
  onClick?: () => void
}) {
  return (
    <div
      onClick={onClick}
      className={cn(
        'rounded-xl border border-line bg-panel shadow-[0_1px_2px_rgba(0,0,0,0.04)]',
        onClick && 'cursor-pointer transition hover:border-accent/50',
        className
      )}
    >
      {children}
    </div>
  )
}

export function SectionHeader({
  title,
  icon,
  action,
  count
}: {
  title: string
  icon?: ReactNode
  action?: ReactNode
  count?: number
}) {
  return (
    <div className="flex items-center justify-between px-5 pt-4 pb-3">
      <div className="flex items-center gap-2">
        {icon && <span className="text-muted">{icon}</span>}
        <h2 className="font-serif text-[15px] font-semibold text-fg">{title}</h2>
        {count !== undefined && (
          <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-muted">{count}</span>
        )}
      </div>
      {action}
    </div>
  )
}

export function Button({
  children,
  variant = 'default',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  size?: 'sm' | 'md'
}) {
  return (
    <button
      {...props}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition disabled:opacity-50 disabled:pointer-events-none',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-9 px-3.5 text-sm',
        variant === 'primary' && 'bg-accent text-accent-fg hover:brightness-110',
        variant === 'default' && 'border border-line bg-panel hover:bg-panel-2',
        variant === 'ghost' && 'text-muted hover:bg-panel-2 hover:text-fg',
        variant === 'danger' && 'border border-danger/30 text-danger hover:bg-danger/10',
        className
      )}
    >
      {children}
    </button>
  )
}

export function CourseTag({ course, className }: { course?: Course; className?: string }) {
  if (!course) return null
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-semibold', className)}
      style={{ backgroundColor: course.color + '1f', color: course.color }}
    >
      {course.code}
    </span>
  )
}

const SOURCE_ICON: Record<SourceId, ReactNode> = {
  lms: <BookOpen size={11} />,
  piazza: <MessageSquare size={11} />,
  zambeel: <School size={11} />,
  outlook: <Mail size={11} />,
  slack: <Hash size={11} />,
  manual: <User size={11} />,
  sample: <Calendar size={11} />
}

export function SourceBadge({ source }: { source: SourceId }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">
      {SOURCE_ICON[source]}
      {SOURCE_LABELS[source]}
    </span>
  )
}

export function EmptyState({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-panel-2 text-muted">{icon}</div>
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="max-w-xs text-xs text-muted">{hint}</p>}
    </div>
  )
}

export function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition',
        checked ? 'bg-accent' : 'bg-panel-2 border border-line'
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
          checked ? 'left-[22px]' : 'left-0.5'
        )}
      />
    </button>
  )
}

export function UnreadDot({ show }: { show: boolean }) {
  return <span className={cn('h-2 w-2 shrink-0 rounded-full', show ? 'bg-accent' : 'bg-transparent')} />
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Chip({
  active,
  onClick,
  children,
  color
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
  color?: string
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition',
        active ? 'border-accent bg-accent/15 text-fg' : 'border-line text-muted hover:text-fg'
      )}
    >
      {color && <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />}
      {children}
    </button>
  )
}
