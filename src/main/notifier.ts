import { Notification } from 'electron'
import type { AppState, DeadlineItem } from '../shared/types'
import type { Store } from './store'

const MAX_PER_TICK = 4

function describeRemaining(ms: number): string {
  const mins = Math.round(ms / 60_000)
  if (mins < 60) return `in ${mins} min`
  const hours = Math.round(mins / 60)
  if (hours < 48) return `in ${hours} hour${hours === 1 ? '' : 's'}`
  return `in ${Math.round(hours / 24)} days`
}

/**
 * Checks every minute for deadlines that are coming up and shows a Windows
 * notification once per reminder threshold (e.g. 24h and 3h before).
 */
export class Notifier {
  private timer: NodeJS.Timeout | null = null

  constructor(
    private store: Store,
    private getState: () => AppState,
    private onClick: (item?: DeadlineItem) => void,
    private onReconnectClick?: () => void
  ) {}

  start(): void {
    this.stop()
    this.timer = setInterval(() => this.check(), 60_000)
    setTimeout(() => this.check(), 5_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  check(): void {
    const state = this.getState()
    const { settings, user } = state
    if (!settings.notificationsEnabled || !Notification.isSupported()) return

    const now = Date.now()
    const todayKey = new Date(now).toISOString().slice(0, 10)
    let dirty = false

    // 1) Notify once per day if a connected account's session/2FA expired and needs a quick reconnect
    for (const src of state.sources) {
      if (!src.lastError) continue
      if (!/expired|sign[- ]?in|not signed in|reconnect|auth|invalid/i.test(src.lastError)) continue
      const authKey = `auth:${src.id}:${todayKey}`
      if (user.notified[authKey]) continue
      this.store.state.user.notified[authKey] = true
      dirty = true
      const n = new Notification({
        title: `LUMS Hub · Reconnect ${src.label}`,
        body: `Your ${src.label} session expired. Click to sign back in.`
      })
      n.on('click', () => (this.onReconnectClick ? this.onReconnectClick() : this.onClick()))
      n.show()
    }

    const courseCode = (id?: string) => state.courses.find((c) => c.id === id)?.code

    // 2) Deadline-Change / Extension Alerts (#4)
    for (const item of state.items) {
      if (!item.previousDue || !item.dueChangedAt) continue
      const changeKey = `duechg:${item.id}:${item.due}`
      if (user.notified[changeKey]) continue
      this.store.state.user.notified[changeKey] = true
      dirty = true
      const code = courseCode(item.courseId)
      const movedLater = new Date(item.due).getTime() > new Date(item.previousDue).getTime()
      const n = new Notification({
        title: `${code ? code + ' · ' : ''}${movedLater ? 'Deadline Extended' : 'Deadline Moved'}`,
        body: `${item.title} is now due ${new Date(item.due).toLocaleString('en-PK', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: 'numeric',
          minute: '2-digit'
        })}`
      })
      n.on('click', () => this.onClick(item))
      n.show()
    }

    // 3) Deadline reminders (skipping non-graded Reference items)
    const thresholds = [...settings.notifyHoursBefore].sort((a, b) => b - a)
    const due: { item: DeadlineItem; remaining: number }[] = []

    for (const item of state.items) {
      if (user.done[item.id] || item.submitted || item.isReference) continue
      const remaining = new Date(item.due).getTime() - now
      if (remaining <= 0) continue
      const hit = thresholds.filter((h) => remaining <= h * 3600_000 && !user.notified[`${item.id}:${h}`])
      if (hit.length === 0) continue
      for (const h of hit) this.store.state.user.notified[`${item.id}:${h}`] = true
      dirty = true
      due.push({ item, remaining })
    }
    if (dirty) this.store.save()
    if (due.length === 0) return

    due.sort((a, b) => a.remaining - b.remaining)

    for (const { item, remaining } of due.slice(0, MAX_PER_TICK)) {
      const code = courseCode(item.courseId)
      const n = new Notification({
        title: `${code ? code + ' · ' : ''}${item.title}`,
        body: `Due ${describeRemaining(remaining)} (${new Date(item.due).toLocaleString('en-PK', {
          weekday: 'short',
          hour: 'numeric',
          minute: '2-digit'
        })})`
      })
      n.on('click', () => this.onClick(item))
      n.show()
    }
    if (due.length > MAX_PER_TICK) {
      const n = new Notification({
        title: 'LUMS Hub',
        body: `+${due.length - MAX_PER_TICK} more deadlines coming up`
      })
      n.on('click', () => this.onClick())
      n.show()
    }
  }
}
