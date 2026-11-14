import {
  addDays,
  differenceInCalendarDays,
  format,
  formatDistanceToNowStrict,
  isToday,
  isTomorrow,
  isYesterday,
  startOfWeek
} from 'date-fns'
import type { AppState, DeadlineItem, Grade, ItemType } from '@shared/types'

export function cn(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ')
}

export type Urgency = 'overdue' | 'critical' | 'soon' | 'later' | 'done'

export function isItemDone(item: DeadlineItem, state: AppState): boolean {
  return !!state.user.done[item.id] || !!item.submitted
}

export function urgencyOf(item: DeadlineItem, state: AppState, now = Date.now()): Urgency {
  if (isItemDone(item, state)) return 'done'
  const ms = new Date(item.due).getTime() - now
  if (ms < 0) return 'overdue'
  if (ms < 24 * 3600_000) return 'critical'
  if (ms < 3 * 24 * 3600_000) return 'soon'
  return 'later'
}

export const URGENCY_STYLES: Record<Urgency, { text: string; bg: string; dot: string; label: string }> = {
  overdue: { text: 'text-rose-500', bg: 'bg-rose-500/10', dot: 'bg-rose-500', label: 'Overdue' },
  critical: { text: 'text-orange-500', bg: 'bg-orange-500/10', dot: 'bg-orange-500', label: 'Due soon' },
  soon: { text: 'text-amber-500', bg: 'bg-amber-500/10', dot: 'bg-amber-500', label: 'This week' },
  later: { text: 'text-muted', bg: 'bg-panel-2', dot: 'bg-slate-400', label: 'Later' },
  done: { text: 'text-emerald-500', bg: 'bg-emerald-500/10', dot: 'bg-emerald-500', label: 'Done' }
}

export const TYPE_LABEL: Record<ItemType, string> = {
  assignment: 'Assignment',
  quiz: 'Quiz',
  exam: 'Exam',
  project: 'Project',
  lab: 'Lab',
  todo: 'To-do',
  other: 'Other'
}

/** "in 5 hours", "2 days ago" */
export function relative(iso: string): string {
  const d = new Date(iso)
  const s = formatDistanceToNowStrict(d, { addSuffix: true })
  return s
}

/** "Today, 11:55 PM", "Tomorrow, 9:00 AM", "Thu 20 Nov, 5:00 PM" */
export function dueLabel(iso: string): string {
  const d = new Date(iso)
  const time = format(d, 'h:mm a')
  if (isToday(d)) return `Today, ${time}`
  if (isTomorrow(d)) return `Tomorrow, ${time}`
  if (isYesterday(d)) return `Yesterday, ${time}`
  return `${format(d, 'EEE d MMM')}, ${time}`
}

/** Short timestamp for feeds: "3:20 PM", "Yesterday", "Mon", "12 Nov" */
export function feedTime(iso: string): string {
  const d = new Date(iso)
  if (isToday(d)) return format(d, 'h:mm a')
  if (isYesterday(d)) return 'Yesterday'
  const days = differenceInCalendarDays(new Date(), d)
  if (days < 7) return format(d, 'EEE')
  return format(d, 'd MMM')
}

export type DeadlineGroup = 'Overdue' | 'Today' | 'Tomorrow' | 'This week' | 'Next week' | 'Later' | 'Done'

export function groupOf(item: DeadlineItem, state: AppState): DeadlineGroup {
  if (isItemDone(item, state)) return 'Done'
  const d = new Date(item.due)
  const now = new Date()
  if (d.getTime() < now.getTime()) return 'Overdue'
  if (isToday(d)) return 'Today'
  if (isTomorrow(d)) return 'Tomorrow'
  const weekStart = startOfWeek(now, { weekStartsOn: 1 })
  if (d < addDays(weekStart, 7)) return 'This week'
  if (d < addDays(weekStart, 14)) return 'Next week'
  return 'Later'
}

export function greeting(date = new Date()): string {
  const h = date.getHours()
  if (h < 5) return 'Up late'
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

export function pct(score: number | null, max: number): number | null {
  if (score === null || max <= 0) return null
  return (score / max) * 100
}

/** Weighted running percentage for a course based on released grades. */
export function courseStanding(grades: Grade[]): { percent: number | null; weightCovered: number } {
  let weighted = 0
  let weights = 0
  let plainSum = 0
  let plainCount = 0
  for (const g of grades) {
    const p = pct(g.score, g.max)
    if (p === null) continue
    plainSum += p
    plainCount++
    if (g.weight) {
      weighted += p * g.weight
      weights += g.weight
    }
  }
  if (weights > 0) return { percent: weighted / weights, weightCovered: weights }
  if (plainCount > 0) return { percent: plainSum / plainCount, weightCovered: 0 }
  return { percent: null, weightCovered: 0 }
}

export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

export function fmtClock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date()
  d.setHours(h, m, 0, 0)
  return format(d, 'h:mm a')
}
