import { useState } from 'react'
import { format } from 'date-fns'
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  Hash,
  Loader2,
  Mail,
  MapPin,
  Megaphone,
  MessageSquare,
  Plus,
  School
} from 'lucide-react'
import type { ClassSession, SourceId } from '@shared/types'
import { assessmentSeqOffsetMs } from '@shared/gradeStats'
import { isSessionActiveOnDate } from '@shared/zambeelParser'
import { useHub } from '@/store'
import { Button, Card, CourseTag, EmptyState, SectionHeader, UnreadDot } from '@/components/ui'
import { DeadlineRow } from '@/components/DeadlineRow'
import { AddTodoDialog } from '@/components/AddTodoDialog'
import { ConnectSheet } from '@/components/ConnectSheet'
import { isAndroidMobileRuntime, isIosMobileRuntime } from '@/mobile/androidHub'
import { cn, feedTime, fmtClock, greeting, isItemDone, minutesOf, needsReconnect, pct } from '@/lib/utils'

export function TodayPage() {
  const { state, navigate, course, markRead, connect, updateInfo, updatingApp, updateProgress, updateStatusMsg, triggerAppUpdate } = useHub()
  const [addTodoOpen, setAddTodoOpen] = useState(false)
  const [connectSheet, setConnectSheet] = useState<'lms' | 'zambeel' | 'piazza' | 'slack' | null>(null)
  const [connectingId, setConnectingId] = useState<SourceId | null>(null)
  const isAndroid = isAndroidMobileRuntime()
  const isIos = isIosMobileRuntime()

  const now = new Date()
  const horizonAhead = now.getTime() + 14 * 24 * 3600_000

  const anyConnected = state.sources.some((s) => s.connected)
  const expiredSources = state.sources.filter(needsReconnect)

  const upcoming = state.items
    .filter((i) => !i.isReference && !isItemDone(i, state) && new Date(i.due).getTime() < horizonAhead)
    .sort((a, b) => a.due.localeCompare(b.due))
  const dueToday = upcoming.filter((i) => new Date(i.due).getTime() - now.getTime() < 24 * 3600_000).length

  const announcements = [...state.announcements].sort((a, b) => b.postedAt.localeCompare(a.postedAt)).slice(0, 4)
  const recentGrades = (() => {
    const normalizeKey = (t: string) =>
      t
        .toLowerCase()
        .replace(/\([^)]*\)/g, '')
        .replace(/\bsuprise\b/g, 'surprise')
        .replace(/\bmid\s+term\b/g, 'midterm')
        .replace(/[^a-z0-9]+/g, '')

    // Identify trailing ungraded 0/max placeholders (e.g. Lab 13 = 0/100 while Lab 1..12 are graded)
    const maxPositiveLabOrQuizByCourse = new Map<string, number>()
    for (const g of state.grades) {
      if ((g.score ?? 0) > 0) {
        const m = g.title.match(/\b(lab|quiz|assignment)\s*(\d{1,2})\b/i)
        if (m) {
          const k = `${g.courseId}|${m[1].toLowerCase()}`
          const n = parseInt(m[2], 10)
          if (n > (maxPositiveLabOrQuizByCourse.get(k) ?? 0)) maxPositiveLabOrQuizByCourse.set(k, n)
        }
      }
    }

    const isRollupOrPlaceholder = (g: (typeof state.grades)[number]) => {
      if (g.score === null) return true
      if (/\b(attend[ae]nce|bonus\s+marks?)\b/i.test(g.title)) return true
      if (/will\s+not\s+be\s+counted/i.test(g.title)) return true
      if (g.score === 0) {
        if (g.source === 'zambeel' || /\b(final|fnlexam)\b/i.test(g.title)) return true
        const m = g.title.match(/\b(lab|quiz|assignment)\s*(\d{1,2})\b/i)
        if (m) {
          const maxPos = maxPositiveLabOrQuizByCourse.get(`${g.courseId}|${m[1].toLowerCase()}`) ?? 0
          if (maxPos >= 3 && parseInt(m[2], 10) > maxPos) return true
        }
      }
      return false
    }

    const byKey = new Map<string, (typeof state.grades)[number]>()
    for (const g of state.grades) {
      if (isRollupOrPlaceholder(g)) continue
      const key = `${g.courseId}|${normalizeKey(g.title)}`
      const prev = byKey.get(key)
      // Always prefer LMS over Zambeel for matching assessments (never let a bulk Zambeel timestamp overwrite LMS!)
      if (
        !prev ||
        (g.source === 'lms' && prev.source !== 'lms') ||
        (g.source === prev.source && g.releasedAt > prev.releasedAt)
      ) {
        byKey.set(key, g)
      }
    }

    const candidates = [...byKey.values()]
    const lmsCandidates = candidates.filter((g) => g.source === 'lms')
    // Only include Zambeel-only grades if they were genuinely newly released after initial sync (not bulk-rebased >25d ago)
    const zamFreshCutoffIso = new Date(now.getTime() - 20 * 86400_000).toISOString()
    const pool =
      lmsCandidates.length >= 4
        ? [
            ...lmsCandidates,
            ...candidates.filter((g) => g.source !== 'lms' && g.releasedAt > zamFreshCutoffIso)
          ]
        : candidates

    return pool
      .sort((a, b) => {
        const cmp = b.releasedAt.localeCompare(a.releasedAt)
        if (cmp !== 0) return cmp
        if (a.source !== b.source) return a.source === 'lms' ? -1 : 1
        return assessmentSeqOffsetMs(b.title) - assessmentSeqOffsetMs(a.title)
      })
      .slice(0, 4)
  })()

  const inboxFeed = [
    ...[...state.emails]
      .filter((e) => (e.tier ? e.tier !== 'muted' : e.important))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, 4)
      .map((e) => ({ id: e.id, icon: <Mail size={13} />, who: e.fromName, text: e.subject, time: e.receivedAt })),
    ...[...state.slack]
      .filter((s) => s.mention)
      .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
      .slice(0, 3)
      .map((m) => ({ id: m.id, icon: <Hash size={13} />, who: `${m.author} · ${m.channel}`, text: m.text, time: m.postedAt })),
    ...[...(state.piazza ?? [])]
      .filter((p) => p.instructor || p.pinned)
      .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
      .slice(0, 3)
      .map((p) => ({ id: p.id, icon: <MessageSquare size={13} />, who: `Piazza · ${p.className}`, text: p.subject, time: p.postedAt }))
  ]
    .sort((a, b) => b.time.localeCompare(a.time))
    .slice(0, 4)

  // Today's remaining classes, or next day with classes (date & finals-week aware!)
  let dayOffset = 0
  let classes: ClassSession[] = []
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const defaultTerm = state.zambeelSummary?.termName
  for (let i = 0; i < 7; i++) {
    const candidateDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i)
    const list = state.sessions
      .filter(
        (s) =>
          isSessionActiveOnDate(s, candidateDay, state.items, defaultTerm) &&
          (i > 0 || minutesOf(s.end) > nowMin)
      )
      .sort((a, b) => a.start.localeCompare(b.start))
    if (list.length) {
      dayOffset = i
      classes = list
      break
    }
  }
  const classDay = new Date(now.getTime() + dayOffset * 24 * 3600_000)
  const classTitle =
    dayOffset === 0 ? "Today's classes" : dayOffset === 1 ? "Tomorrow's classes" : `${format(classDay, 'EEEE')}'s classes`

  const nextClass = dayOffset === 0 ? classes[0] : undefined
  const nextCourse = nextClass ? course(nextClass.courseId) : undefined
  const nextDiff = nextClass ? minutesOf(nextClass.start) - nowMin : null

  const name = state.settings.userName.trim().split(' ')[0]

  const quickConnect = async (id: SourceId) => {
    if (id === 'lms' || id === 'zambeel' || id === 'piazza' || ((isAndroid || isIos) && id === 'slack')) {
      setConnectSheet(id as 'lms' | 'zambeel' | 'piazza' | 'slack')
      return
    }
    setConnectingId(id)
    try {
      await connect(id)
    } finally {
      setConnectingId(null)
    }
  }

  return (
    <div className="space-y-5">
      {/* Minimal Editorial Header */}
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-muted">{format(now, 'EEEE, d MMMM')}</p>
          <h1 className="mt-0.5 text-2xl font-semibold tracking-tight text-fg sm:text-[26px]">
            {greeting(now)}
            {name ? `, ${name}` : ''}
          </h1>
          <p className="mt-0.5 text-xs text-muted sm:text-sm">
            {dueToday > 0
              ? `${dueToday} due in the next 24 hours.`
              : upcoming.length > 0
                ? `${upcoming.length} upcoming this week.`
                : anyConnected
                  ? 'All caught up.'
                  : 'Connect your LUMS accounts below to get started.'}
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={() => setAddTodoOpen(true)}>
          <Plus size={14} /> New to-do
        </Button>
      </div>

      {/* 1-Click App Update Banner whenever a newer GitHub Release tag is published */}
      {updateInfo?.hasUpdate && (
        <div className="rounded-2xl border border-fg/20 bg-panel px-4 py-3 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-fg">
                {updatingApp ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
              </span>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-fg">
                  LUMS Hub v{updateInfo.latestVersion} is available
                </div>
                <div className="truncate text-[11px] text-muted">
                  {updateProgress
                    ? updateProgress.stage
                    : updateStatusMsg || 'All your accounts, courses & data stay saved'}
                </div>
              </div>
            </div>
            <Button
              size="sm"
              variant="primary"
              disabled={updatingApp}
              onClick={triggerAppUpdate}
              className="h-8 px-3.5 text-xs"
            >
              {updatingApp
                ? `${updateProgress?.percent ?? 0}%`
                : 'Update now'}
            </Button>
          </div>
          {updatingApp && updateProgress && (
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
              <div
                className="h-full rounded-full bg-accent transition-all duration-200"
                style={{ width: `${Math.max(4, updateProgress.percent)}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* 1-Tap Reconnect Banner whenever any account's 2FA / web session expires */}
      {expiredSources.length > 0 && (
        <div className="space-y-2">
          {expiredSources.map((src) => {
            const busy = connectingId === src.id
            return (
              <div
                key={src.id}
                className="flex items-center justify-between gap-3 rounded-2xl border border-warn/35 bg-warn/8 px-4 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <AlertCircle size={15} className="shrink-0 text-warn" />
                  <div className="min-w-0 text-xs">
                    <span className="font-semibold text-fg">{src.label} needs reconnect</span>
                    <span className="hidden text-muted sm:inline"> · Session expired — sign back in to resume syncing</span>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => quickConnect(src.id)}
                  className="h-7 shrink-0 px-3 text-xs"
                >
                  {busy ? (
                    <>
                      <Loader2 size={12} className="spin" /> Opening…
                    </>
                  ) : (
                    'Reconnect'
                  )}
                </Button>
              </div>
            )
          })}
        </div>
      )}

      {/* First-run / Empty phone setup card — effortless 1-tap connect right on Today! */}
      {!anyConnected && (
        <Card className="p-4 sm:p-5">
          <div className="mb-3">
            <h2 className="text-sm font-semibold text-fg">Quick Setup</h2>
            <p className="mt-0.5 text-xs text-muted">
              {isIos || isAndroid
                ? 'Tap any account below to sign in — your credentials and sessions stay saved locally on this device.'
                : 'Connect your LUMS accounts below — your credentials and sessions stay saved locally on your computer.'}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              { id: 'lms' as SourceId, label: 'LUMS LMS', desc: 'Courses, files, grades & deadlines', icon: <BookOpen size={16} /> },
              { id: 'piazza' as SourceId, label: 'Piazza', desc: 'Q&A and instructor notes', icon: <MessageSquare size={16} /> },
              { id: 'outlook' as SourceId, label: 'Outlook', desc: 'LUMS Microsoft 365 mail', icon: <Mail size={16} /> },
              { id: 'slack' as SourceId, label: 'Slack', desc: 'Course workspaces & DMs', icon: <Hash size={16} /> },
              { id: 'zambeel' as SourceId, label: 'Zambeel', desc: 'Schedule, exams, credits & grades', icon: <School size={16} /> }
            ].map((item) => {
              const busy = connectingId === item.id
              return (
                <button
                  key={item.id}
                  onClick={() => quickConnect(item.id)}
                  disabled={busy}
                  className="flex items-center gap-3 rounded-xl border border-line bg-panel-2/40 p-3 text-left transition hover:border-fg/25 hover:bg-panel-2 active:scale-[0.99]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-panel text-fg shadow-2xs">
                    {busy ? <Loader2 size={15} className="spin" /> : item.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-fg">{item.label}</div>
                    <div className="truncate text-[11px] text-muted">{item.desc}</div>
                  </div>
                  <span className="text-xs font-medium text-fg">Connect</span>
                </button>
              )
            })}
          </div>
        </Card>
      )}

      {/* Subtle single-line Next-Class banner when you have a class today */}
      {nextClass && nextCourse && nextDiff !== null && (
        <button
          onClick={() => navigate('/calendar')}
          className="flex w-full items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-3 text-left transition hover:border-fg/20 active:scale-[0.99]"
        >
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: nextCourse.color }} />
          <span className="text-xs font-semibold text-fg">{nextCourse.code}</span>
          <span className="truncate text-xs text-muted">
            {fmtClock(nextClass.start)} – {fmtClock(nextClass.end)}
            {nextClass.location ? ` · ${nextClass.location}` : ''}
          </span>
          <span className="ml-auto shrink-0 rounded-md bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-fg tabular-nums">
            {nextDiff <= 0 ? 'Now' : nextDiff < 60 ? `in ${nextDiff}m` : `in ${Math.floor(nextDiff / 60)}h ${nextDiff % 60}m`}
          </span>
        </button>
      )}

      {/* Focused 2-column layout */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Up Next + Announcements */}
        <div className="space-y-5 lg:col-span-7">
          <Card>
            <SectionHeader
              title="Up next"
              count={upcoming.length}
              action={
                <button
                  onClick={() => navigate('/deadlines')}
                  className="flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"
                >
                  All <ArrowRight size={12} />
                </button>
              }
            />
            <div className="divide-y divide-line border-t border-line">
              {upcoming.slice(0, 6).map((i) => (
                <DeadlineRow key={i.id} item={i} compact />
              ))}
              {upcoming.length === 0 && (
                <EmptyState icon={<CheckCircle2 size={18} />} title="Nothing due this week" />
              )}
            </div>
          </Card>

          <Card>
            <SectionHeader title="Announcements" />
            <div className="divide-y divide-line border-t border-line">
              {announcements.map((a) => {
                const unread = !state.user.read[a.id]
                return (
                  <div
                    key={a.id}
                    onClick={() => {
                      markRead([a.id])
                      if (a.courseId) navigate(`/courses/${a.courseId}`)
                    }}
                    className="flex cursor-pointer gap-3 px-4 py-3 transition hover:bg-panel-2/40 sm:px-5"
                  >
                    <div className="pt-1.5">
                      <UnreadDot show={unread} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <CourseTag course={course(a.courseId)} />
                        <span className="ml-auto shrink-0 text-[11px] text-muted">{feedTime(a.postedAt)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-[13.5px] font-medium text-fg">{a.title}</div>
                      <p className="selectable mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted">{a.body}</p>
                    </div>
                  </div>
                )
              })}
              {announcements.length === 0 && <EmptyState icon={<Megaphone size={18} />} title="No announcements" />}
            </div>
          </Card>
        </div>

        {/* Right: Classes + Inbox */}
        <div className="space-y-5 lg:col-span-5">
          <Card>
            <SectionHeader
              title={classTitle}
              action={
                <button onClick={() => navigate('/calendar')} className="text-xs font-medium text-muted hover:text-fg">
                  Schedule
                </button>
              }
            />
            <div className="divide-y divide-line border-t border-line">
              {classes.map((s) => {
                const c = course(s.courseId)
                const live = dayOffset === 0 && minutesOf(s.start) <= nowMin && nowMin < minutesOf(s.end)
                return (
                  <div key={s.id} className={cn('flex items-center gap-3 px-4 py-3 sm:px-5', live && 'bg-accent-soft')}>
                    <span className="h-7 w-1 shrink-0 rounded-full" style={{ backgroundColor: c?.color }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13.5px] font-semibold text-fg">{c?.code}</span>
                        <span className="text-xs text-muted tabular-nums">
                          {fmtClock(s.start)} – {fmtClock(s.end)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-muted">
                        <span className="truncate">{c?.name}</span>
                        {s.location && (
                          <span className="inline-flex shrink-0 items-center gap-1">
                            <MapPin size={10} />
                            {s.location}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
              {classes.length === 0 && (
                <div className="px-4 py-6 text-center">
                  <Clock size={18} className="mx-auto mb-1.5 text-muted" />
                  <p className="text-xs text-muted">No class schedule synced yet</p>
                  <Button size="sm" className="mt-2.5" onClick={() => setConnectSheet('zambeel')}>
                    Connect Zambeel
                  </Button>
                </div>
              )}
            </div>
          </Card>

          {recentGrades.length > 0 && (
            <Card>
              <SectionHeader
                title="Recent grades"
                action={
                  <button
                    onClick={() => navigate('/grades')}
                    className="flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"
                  >
                    All <ArrowRight size={12} />
                  </button>
                }
              />
              <div className="divide-y divide-line border-t border-line">
                {recentGrades.map((g) => {
                  const c = course(g.courseId)
                  const p = pct(g.score, g.max)
                  return (
                    <button
                      key={g.id}
                      onClick={() => navigate('/grades')}
                      className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition hover:bg-panel-2/40 sm:px-5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <CourseTag course={c} />
                          <span className="truncate text-[13px] font-medium text-fg">{g.title}</span>
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-muted">{feedTime(g.releasedAt)}</div>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <span className="text-xs font-semibold text-fg">
                          {g.score ?? '–'}
                          <span className="font-normal text-muted">/{g.max}</span>
                        </span>
                        {p !== null && (
                          <span
                            className={cn(
                              'ml-2 text-[11px] font-semibold',
                              p >= 80 ? 'text-ok' : p >= 60 ? 'text-warn' : 'text-danger'
                            )}
                          >
                            {p.toFixed(0)}%
                          </span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            </Card>
          )}

          <Card>
            <SectionHeader
              title="Inbox"
              action={
                <button onClick={() => navigate('/inbox')} className="text-xs font-medium text-muted hover:text-fg">
                  Open
                </button>
              }
            />
            <div className="divide-y divide-line border-t border-line">
              {inboxFeed.map((f) => (
                <button
                  key={f.id}
                  onClick={() => navigate('/inbox')}
                  className="flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-panel-2/40 sm:px-5"
                >
                  <span className="mt-0.5 text-muted">{f.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={cn('truncate text-xs', !state.user.read[f.id] ? 'font-semibold text-fg' : 'text-muted')}>
                        {f.who}
                      </span>
                      <span className="ml-auto shrink-0 text-[10px] text-muted">{feedTime(f.time)}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[13px] text-fg">{f.text}</div>
                  </div>
                </button>
              ))}
              {inboxFeed.length === 0 && <EmptyState icon={<Mail size={18} />} title="Inbox is quiet" />}
            </div>
          </Card>
        </div>
      </div>

      {addTodoOpen && <AddTodoDialog onClose={() => setAddTodoOpen(false)} />}
      {connectSheet && <ConnectSheet source={connectSheet} onClose={() => setConnectSheet(null)} />}
    </div>
  )
}
