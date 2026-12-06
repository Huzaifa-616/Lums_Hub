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
        'card-surface rounded-2xl border border-line bg-panel',
        onClick && 'cursor-pointer transition-colors duration-150 hover:border-fg/20 active:bg-panel-2/40',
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
    <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2.5 sm:px-5">
      <div className="flex min-w-0 items-center gap-2">
        {icon && <span className="shrink-0 text-muted">{icon}</span>}
        <h2 className="truncate text-[13px] font-semibold tracking-tight text-fg">{title}</h2>
        {count !== undefined && count > 0 && (
          <span className="shrink-0 text-xs font-medium text-muted tabular-nums">{count}</span>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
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
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl font-medium whitespace-nowrap transition-all duration-150 disabled:pointer-events-none disabled:opacity-45',
        size === 'sm' ? 'h-8 px-3 text-xs' : 'h-10 px-4 text-sm',
        variant === 'primary' && 'bg-accent text-accent-fg hover:opacity-90 active:scale-[0.98]',
        variant === 'default' && 'border border-line bg-panel text-fg hover:bg-panel-2 active:scale-[0.98]',
        variant === 'ghost' && 'text-muted hover:bg-panel-2 hover:text-fg',
        variant === 'danger' && 'border border-danger/25 text-danger hover:bg-danger/10',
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
    <span className={cn('inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-fg/85', className)}>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: course.color }} />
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
  manual: <User size={11} />
}

export function SourceBadge({ source }: { source: SourceId }) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-muted">
      {SOURCE_ICON[source]}
      {SOURCE_LABELS[source]}
    </span>
  )
}

export function EmptyState({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 px-6 py-10 text-center">
      <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-xl bg-panel-2 text-muted">{icon}</div>
      <p className="text-sm font-medium text-fg">{title}</p>
      {hint && <p className="max-w-xs text-xs leading-relaxed text-muted">{hint}</p>}
    </div>
  )
}

export function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors',
        checked ? 'bg-accent' : 'border border-line bg-panel-2'
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full transition-all',
          checked ? 'left-[22px] bg-accent-fg' : 'left-0.5 bg-white shadow-xs'
        )}
      />
    </button>
  )
}

export function UnreadDot({ show }: { show: boolean }) {
  return <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', show ? 'bg-link' : 'bg-transparent')} />
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const mobileEmpty = !subtitle && !actions
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3',
        mobileEmpty ? 'mb-5 hidden md:flex' : 'mb-3 md:mb-5',
        !subtitle && !!actions && 'justify-end md:justify-between'
      )}
    >
      <div className={cn('min-w-0', !subtitle && 'hidden md:block')}>
        <h1 className="hidden text-2xl font-semibold tracking-tight text-fg md:block">{title}</h1>
        {subtitle && <p className="text-xs text-muted md:mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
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
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-all active:scale-95',
        active
          ? 'border-accent bg-accent text-accent-fg'
          : 'border-line bg-panel text-muted hover:bg-panel-2 hover:text-fg'
      )}
    >
      {color && (
        <span
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: active ? 'currentColor' : color }}
        />
      )}
      {children}
    </button>
  )
}
