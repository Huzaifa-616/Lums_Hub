import type {
  AppState,
  ClassSession,
  Course,
  CourseResource,
  DeadlineItem,
  Email,
  GradeStatOverride,
  InboxDetail,
  NewTodo,
  PiazzaPost,
  ProseReviewPatch,
  SlackMessage,
  SourceData,
  SourceId,
  SourceStatus
} from '../shared/types'
import { emptySourceData, Store } from './store'
import { extractProseDeadlines } from '../shared/proseDeadlines'
import { classifyLumsEmail, detectReferenceItem } from '../shared/inboxClassifier'
import { enrichGradesWithStats } from '../shared/gradeStats'
import { addDaysYmd, classifyTermRole, formatLocalYmd } from '../shared/zambeelParser'

export type SyncLog = (msg: string) => void

/**
 * A data source (LMS, Piazza, Outlook, Slack, Zambeel...). Each one returns a full
 * snapshot of what it knows; the hub replaces that source's previous snapshot.
 */
export interface DataSource {
  id: SourceId
  label: string
  isConnected(): boolean
  probeExistingSession?(): Promise<boolean>
  connect?(): Promise<boolean>
  loginWithCredentials?(username: string, password: string): Promise<string>
  disconnect?(): Promise<void>
  fetchFullEmail?(email: Email): Promise<InboxDetail>
  fetchFullPost?(post: PiazzaPost): Promise<InboxDetail>
  fetchFullMessage?(msg: SlackMessage): Promise<InboxDetail>
  sync(prev: SourceData, log: SyncLog): Promise<SourceData>
}

const ACTIVE_SOURCES: SourceId[] = ['lms', 'piazza', 'outlook', 'slack', 'zambeel', 'manual']

const PLANNED: { id: SourceId; label: string }[] = [
  { id: 'lms', label: 'LMS' },
  { id: 'piazza', label: 'Piazza' },
  { id: 'outlook', label: 'Outlook' },
  { id: 'slack', label: 'Slack' },
  { id: 'zambeel', label: 'Zambeel' }
]

export class Hub {
  private sources: DataSource[] = []
  private syncing: Promise<void> | null = null

  constructor(private store: Store) {}

  register(source: DataSource): void {
    this.sources.push(source)
  }

  getSource(id: SourceId): DataSource | undefined {
    return this.sources.find((s) => s.id === id)
  }

  /** Build the merged state the UI sees. */
  getState(): AppState {
    const s = this.store.state
    const merged = emptySourceData()
    const courseById = new Map<string, Course>()

    for (const id of ACTIVE_SOURCES) {
      if (!s.data[id]) continue
      const d = this.store.getSourceData(id)
      for (const c of d.courses) {
        if (/^course:(SDSB|SBASSE|MCB|REDC|SAHSOL|SOE|PDC|AUDI)\d/i.test(c.id)) continue
        const cleanSec = c.section && /^([SLRT]\d{1,2}|0?\d{1,2})$/i.test(c.section) ? c.section : undefined
        const prev = courseById.get(c.id)
        if (!prev) {
          courseById.set(c.id, { ...c, section: cleanSec })
        } else {
          // Prefer LMS metadata for primary title/url, while enriching with Zambeel credits/section/officialGrade/zambeelStanding/instructor
          if (c.source === 'lms') {
            courseById.set(c.id, {
              ...prev,
              ...c,
              instructor: c.instructor ?? prev.instructor,
              credits: c.credits ?? prev.credits,
              section: cleanSec ?? prev.section,
              officialGrade: c.officialGrade ?? prev.officialGrade,
              zambeelStanding: c.zambeelStanding ?? prev.zambeelStanding,
              term: prev.term,
              isFutureTerm: false
            })
          } else {
            if ((!prev.name || prev.name === prev.code) && c.name && c.name !== c.code) prev.name = c.name
            if (!prev.instructor && c.instructor) prev.instructor = c.instructor
            if (!prev.credits && c.credits) prev.credits = c.credits
            if (cleanSec && !prev.section) prev.section = cleanSec
            if (c.officialGrade) prev.officialGrade = c.officialGrade
            if (c.zambeelStanding !== undefined) prev.zambeelStanding = c.zambeelStanding
            if (c.term && !prev.term) prev.term = c.term
            if (!prev.url && c.url) prev.url = c.url
          }
        }
      }
      if (d.zambeelSummary) {
        merged.zambeelSummary = { ...(merged.zambeelSummary ?? {}), ...d.zambeelSummary }
      }
      merged.items.push(...d.items)
      merged.grades.push(...d.grades)
      merged.sessions.push(...d.sessions)
      merged.announcements.push(...d.announcements)
      merged.emails.push(...d.emails)
      merged.slack.push(...d.slack)
      merged.piazza.push(...(d.piazza ?? []))
      merged.events.push(...d.events)
      merged.resources.push(...(d.resources ?? []))
    }
    const futureCutoffYmd = addDaysYmd(formatLocalYmd(new Date()), 10)
    merged.courses = [...courseById.values()].map((c) => {
      if (c.source === 'lms') return { ...c, isFutureTerm: false }
      const cSessions = merged.sessions.filter((ss) => ss.courseId === c.id && ss.startDate)
      if (cSessions.length > 0) {
        const allFuture = cSessions.every((ss) => ss.startDate! > futureCutoffYmd)
        return { ...c, isFutureTerm: allFuture }
      }
      if (c.term) {
        return { ...c, isFutureTerm: classifyTermRole(c.term) === 'future' }
      }
      return c
    })
    const proseItems = extractProseDeadlines(merged)
    const dismissed = s.user.dismissedProse ?? {}
    const confirmed = s.user.confirmedProse ?? {}

    for (const p of proseItems) {
      if (dismissed[p.id]) continue
      const patch = confirmed[p.id]
      merged.items.push({
        ...p,
        ...(patch?.title ? { title: patch.title } : {}),
        ...(patch?.due ? { due: patch.due } : {})
      })
    }

    // Tag non-graded informational items (`isReference`), deduplicate same-slot LMS+Zambeel exams & classify Outlook emails
    const rawTaggedItems = merged.items.map((it) =>
      it.isReference !== undefined ? it : { ...it, isReference: detectReferenceItem(it) }
    )
    const dedupedItems: typeof rawTaggedItems = []
    for (const it of rawTaggedItems) {
      if (it.type === 'exam' && it.courseId) {
        const dueMs = Date.parse(it.due)
        const dupIdx = dedupedItems.findIndex(
          (ex) =>
            ex.type === 'exam' &&
            ex.courseId === it.courseId &&
            ex.source !== it.source &&
            Math.abs(Date.parse(ex.due) - dueMs) <= 2 * 3600_000
        )
        if (dupIdx >= 0) {
          const prevEx = dedupedItems[dupIdx]
          const preferNew = it.source === 'zambeel' && prevEx.source !== 'zambeel'
          const winner = preferNew ? it : prevEx
          const loser = preferNew ? prevEx : it
          if (s.user.done[loser.id] && !s.user.done[winner.id]) {
            s.user.done[winner.id] = s.user.done[loser.id]
          }
          dedupedItems[dupIdx] = {
            ...winner,
            description: winner.description || loser.description,
            links: winner.links?.length ? winner.links : loser.links
          }
          continue
        }
      }
      dedupedItems.push(it)
    }
    merged.items = dedupedItems
    merged.emails = merged.emails.map((em) => {
      const cls = classifyLumsEmail(em, merged.courses, s.settings.pinnedSocieties ?? [])
      return { ...em, tier: cls.tier, societyTag: cls.societyTag, important: cls.important }
    })
    const nowGradeMs = Date.now()
    const pastClampIso = new Date(nowGradeMs - 21 * 86400_000).toISOString()
    merged.grades = enrichGradesWithStats(
      merged.grades.map((g) => {
        const ms = Date.parse(g.releasedAt)
        return !Number.isFinite(ms) || ms > nowGradeMs ? { ...g, releasedAt: pastClampIso } : g
      }),
      {
        announcements: merged.announcements,
        piazza: merged.piazza,
        slack: merged.slack,
        emails: merged.emails
      },
      s.user.gradeStats
    )

    const sources: SourceStatus[] = PLANNED.map((p) => {
      const real = this.sources.find((x) => x.id === p.id)
      const meta = s.meta[p.id] ?? {}
      return {
        id: p.id,
        label: p.label,
        connected: real ? real.isConnected() : false,
        canConnect: !!real?.connect,
        account: meta.account,
        lastSync: meta.lastSync,
        lastError: meta.lastError,
        log: meta.log
      }
    })

    return {
      ...merged,
      settings: s.settings,
      user: s.user,
      sources
    }
  }

  /** Pull fresh data from every connected source — LMS first, then all secondary sources in parallel! */
  async syncAll(): Promise<void> {
    if (this.syncing) return this.syncing
    this.syncing = (async () => {
      const lms = this.sources.find((s) => s.id === 'lms')
      if (lms) {
        if (!lms.isConnected() && lms.probeExistingSession) {
          await lms.probeExistingSession().catch(() => false)
        }
        if (lms.isConnected()) {
          await this.syncSource(lms)
        }
      }

      const others = this.sources.filter((s) => s.id !== 'lms')
      await Promise.allSettled(
        others.map(async (src) => {
          if (!src.isConnected() && src.probeExistingSession) {
            await src.probeExistingSession().catch(() => false)
          }
          if (!src.isConnected()) return
          await this.syncSource(src)
        })
      )
      this.store.save()
    })().finally(() => {
      this.syncing = null
    })
    return this.syncing
  }

  async syncSource(src: DataSource): Promise<void> {
    const meta = this.store.meta(src.id)
    const logs: string[] = []
    const log: SyncLog = (msg) => logs.push(msg)
    const prev = this.store.getSourceData(src.id)
    try {
      const data = await src.sync(prev, log)

      // Feature #4: Detect shifted / extended deadlines (>= 15 min difference) and preserve recent shift badges for 48h
      if (prev.items.length > 0 && data.items.length > 0) {
        const prevMap = new Map(prev.items.map((it) => [it.id, it]))
        const nowMs = Date.now()
        for (const it of data.items) {
          const old = prevMap.get(it.id)
          if (!old) continue
          const oldMs = new Date(old.due).getTime()
          const newMs = new Date(it.due).getTime()
          if (Number.isFinite(oldMs) && Number.isFinite(newMs) && Math.abs(newMs - oldMs) >= 15 * 60_000) {
            it.previousDue = old.due
            it.dueChangedAt = new Date(nowMs).toISOString()
          } else if (old.previousDue && old.dueChangedAt && nowMs - new Date(old.dueChangedAt).getTime() < 48 * 3600_000) {
            it.previousDue = old.previousDue
            it.dueChangedAt = old.dueChangedAt
          }
        }
      }

      this.store.setSourceData(src.id, data)
      meta.lastSync = new Date().toISOString()
      meta.lastError = undefined
      meta.log = logs
      this.store.save()
    } catch (err) {
      meta.lastError = err instanceof Error ? err.message : String(err)
      meta.log = logs
      this.store.save()
      console.error(`[sync] ${src.id} failed:`, err)
    }
  }

  async connect(id: SourceId): Promise<boolean> {
    const src = this.getSource(id)
    if (!src?.connect) return false
    const ok = await src.connect()
    if (ok) {
      await this.syncSource(src)
      this.store.save()
    }
    return ok
  }

  async loginLmsWithCredentials(username: string, password: string): Promise<void> {
    const src = this.getSource('lms')
    if (!src?.loginWithCredentials) throw new Error('LMS login not supported')
    await src.loginWithCredentials(username, password)
    await this.syncSource(src)
    this.store.save()
  }

  async loginZambeelWithCredentials(username: string, password: string): Promise<void> {
    const src = this.getSource('zambeel')
    if (!src?.loginWithCredentials) throw new Error('Zambeel login not supported')
    await src.loginWithCredentials(username, password)
    await this.syncSource(src)
    this.store.save()
  }

  async loginPiazzaWithCredentials(email: string, password: string): Promise<void> {
    const src = this.getSource('piazza')
    if (!src?.loginWithCredentials) throw new Error('Piazza login not supported')
    await src.loginWithCredentials(email, password)
    await this.syncSource(src)
    this.store.save()
  }

  reviewProseItem(itemId: string, action: 'confirm' | 'dismiss' | 'edit', patch?: ProseReviewPatch): void {
    const u = this.store.state.user
    u.dismissedProse = u.dismissedProse ?? {}
    u.confirmedProse = u.confirmedProse ?? {}
    if (action === 'dismiss') {
      u.dismissedProse[itemId] = true
      delete u.confirmedProse[itemId]
    } else if (action === 'confirm') {
      delete u.dismissedProse[itemId]
      u.confirmedProse[itemId] = u.confirmedProse[itemId] ?? {}
    } else if (action === 'edit') {
      delete u.dismissedProse[itemId]
      u.confirmedProse[itemId] = { ...(u.confirmedProse[itemId] ?? {}), ...(patch ?? {}) }
    }
    this.store.save()
  }

  setGradeStats(gradeId: string, stats: GradeStatOverride | null): void {
    const u = this.store.state.user
    u.gradeStats = u.gradeStats ?? {}
    if (!stats || (stats.mean === undefined && stats.sd === undefined && stats.median === undefined)) {
      delete u.gradeStats[gradeId]
    } else {
      u.gradeStats[gradeId] = stats
    }
    this.store.save()
  }

  async disconnect(id: SourceId): Promise<void> {
    const src = this.getSource(id)
    if (src?.disconnect) await src.disconnect()
    delete this.store.state.data[id]
    const meta = this.store.meta(id)
    meta.connected = false
    meta.account = undefined
    meta.lastError = undefined
    meta.log = undefined
    this.store.save()
  }

  getKnownCourses(): Course[] {
    return this.getState().courses
  }

  addClassSessions(sessions: Omit<ClassSession, 'id'>[]): void {
    const src = this.getSource('zambeel') as (DataSource & { addSessions?: (s: Omit<ClassSession, 'id'>[]) => void }) | undefined
    if (!src?.addSessions) throw new Error('Zambeel source not available')
    src.addSessions(sessions)
  }

  deleteClassSession(sessionId: string): void {
    const src = this.getSource('zambeel') as (DataSource & { deleteSession?: (id: string) => void }) | undefined
    if (!src?.deleteSession) throw new Error('Zambeel source not available')
    src.deleteSession(sessionId)
  }

  async openResource(resource: CourseResource): Promise<string> {
    const src = this.getSource('lms') as (DataSource & { openResource?: (r: CourseResource) => Promise<string> }) | undefined
    if (!src?.openResource) throw new Error('LMS source not available')
    return src.openResource(resource)
  }

  async ensureCachedResource(resource: CourseResource): Promise<{ filePath: string; fileName: string; mimeType: string }> {
    const src = this.getSource('lms') as
      | (DataSource & {
          ensureCachedResource?: (r: CourseResource) => Promise<{ filePath: string; fileName: string; mimeType: string }>
        })
      | undefined
    if (!src?.ensureCachedResource) throw new Error('LMS source not available')
    return src.ensureCachedResource(resource)
  }

  async downloadResource(resource: CourseResource, parentWin: import('electron').BrowserWindow | null): Promise<string | null> {
    const src = this.getSource('lms') as
      | (DataSource & { downloadResource?: (r: CourseResource, p: import('electron').BrowserWindow | null) => Promise<string | null> })
      | undefined
    if (!src?.downloadResource) throw new Error('LMS source not available')
    return src.downloadResource(resource, parentWin)
  }

  setDone(itemId: string, done: boolean): void {
    const user = this.store.state.user
    if (done) user.done[itemId] = new Date().toISOString()
    else delete user.done[itemId]
    this.store.save()
  }

  markRead(ids: string[]): void {
    for (const id of ids) this.store.state.user.read[id] = true
    this.store.save()
  }

  addTodo(todo: NewTodo): void {
    const data = this.store.getSourceData('manual')
    const item: DeadlineItem = {
      id: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title: todo.title.trim() || 'Untitled',
      due: todo.due,
      courseId: todo.courseId || undefined,
      type: todo.type ?? 'todo',
      description: todo.description,
      source: 'manual'
    }
    data.items.push(item)
    this.store.setSourceData('manual', data)
    this.store.save()
  }

  deleteTodo(id: string): void {
    const data = this.store.getSourceData('manual')
    data.items = data.items.filter((i) => i.id !== id)
    this.store.setSourceData('manual', data)
    delete this.store.state.user.done[id]
    this.store.save()
  }

  /** Load full message body, clickable links, and answers/thread replies on demand and cache locally. */
  async getInboxDetail(kind: 'email' | 'piazza' | 'slack', id: string): Promise<InboxDetail> {
    if (kind === 'email') {
      const data = this.store.getSourceData('outlook')
      const email = data.emails.find((e) => e.id === id)
      if (!email) return { body: '' }
      const src = this.getSource('outlook')
      if (src?.fetchFullEmail) {
        const detail = await src.fetchFullEmail(email)
        if (detail.body) email.body = detail.body
        if (detail.links?.length) email.links = detail.links
        this.store.save()
        return detail
      }
      return { body: email.body || email.preview, links: email.links }
    }

    if (kind === 'piazza') {
      const data = this.store.getSourceData('piazza')
      const post = (data.piazza ?? []).find((p) => p.id === id)
      if (!post) return { body: '' }
      const src = this.getSource('piazza')
      if (src?.fetchFullPost) {
        const detail = await src.fetchFullPost(post)
        if (detail.body) post.body = detail.body
        if (detail.links?.length) post.links = detail.links
        if (detail.replies?.length) post.replies = detail.replies
        this.store.save()
        return detail
      }
      return { body: post.body || post.snippet, links: post.links, replies: post.replies }
    }

    const data = this.store.getSourceData('slack')
    const msg = data.slack.find((s) => s.id === id)
    if (!msg) return { body: '' }
    const src = this.getSource('slack')
    if (src?.fetchFullMessage) {
      const detail = await src.fetchFullMessage(msg)
      if (detail.body) msg.text = detail.body
      if (detail.links?.length) msg.links = detail.links
      if (detail.replies?.length) msg.replies = detail.replies
      this.store.save()
      return detail
    }
    return { body: msg.text, links: msg.links, replies: msg.replies }
  }
}
