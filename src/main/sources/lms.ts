import type { BrowserWindow } from 'electron'
import type { Announcement, CalendarEvent, Course, DeadlineItem, Grade, SourceData } from '../../shared/types'
import type { Store } from '../store'
import { emptySourceData } from '../store'
import type { DataSource, SyncLog } from '../hub'
import {
  AuthError,
  getJson,
  guessType,
  makeCourse,
  openSignInWindow,
  parseCourseCode,
  partition,
  shortHash,
  silentSignIn,
  stripHtml,
  toIso
} from './common'
import { icsToItems, parseIcs } from './ics'

/**
 * LUMS LMS runs on Sakai. Sakai's website loads its own data from JSON
 * addresses under /direct/..., using your normal login. After you sign in
 * through the LMS page, this source reads the same JSON with that login.
 */
const BASE = 'https://lms.lums.edu.pk'
const PARTITION = 'lms'
const SECRET_ICS = 'lms.icsUrl'

type Any = Record<string, any>

export class LmsSource implements DataSource {
  id = 'lms' as const
  label = 'LMS'

  constructor(
    private store: Store,
    private parent: () => BrowserWindow | null
  ) {}

  private get ses() {
    return partition(PARTITION)
  }

  isConnected(): boolean {
    return !!this.store.meta('lms').connected || !!this.store.getSecret(SECRET_ICS)
  }

  hasCalendarLink(): boolean {
    return !!this.store.getSecret(SECRET_ICS)
  }

  setCalendarLink(url: string): void {
    const clean = url.trim()
    if (clean && !/^(https?|webcal):\/\//i.test(clean)) throw new Error('That does not look like a calendar link')
    this.store.setSecret(SECRET_ICS, clean ? clean.replace(/^webcal:/i, 'https:') : null)
    this.store.save()
  }

  /** Who is signed in to LMS right now (null if nobody). */
  private async whoAmI(): Promise<string | null> {
    const s = await getJson<Any>(this.ses, `${BASE}/direct/session/current.json`)
    const id = s?.userId ?? s?.userEid
    if (!id || id === 'anonymous') return null
    return (s.userDisplayName as string) || (s.userEid as string) || String(id)
  }

  private check = async () => (await this.whoAmI().catch(() => null)) !== null

  async connect(): Promise<boolean> {
    const ok = await openSignInWindow({
      partitionId: PARTITION,
      url: `${BASE}/portal/login`,
      title: 'Sign in to LUMS LMS',
      check: this.check,
      parent: this.parent()
    })
    if (ok) {
      const meta = this.store.meta('lms')
      meta.connected = true
      meta.account = (await this.whoAmI().catch(() => null)) ?? undefined
      meta.lastError = undefined
      this.store.save()
    }
    return ok
  }

  async disconnect(): Promise<void> {
    await this.ses.clearStorageData()
    const meta = this.store.meta('lms')
    meta.connected = false
    meta.account = undefined
    this.store.setSecret(SECRET_ICS, null)
    this.store.save()
  }

  async sync(prev: SourceData, log: SyncLog): Promise<SourceData> {
    const meta = this.store.meta('lms')
    const out = emptySourceData()
    let sessionOk = false

    if (meta.connected) {
      let who = await this.whoAmI().catch(() => null)
      if (!who) {
        log('Session expired, trying to sign in again quietly…')
        const renewed = await silentSignIn({ partitionId: PARTITION, url: `${BASE}/portal/login`, check: this.check })
        who = renewed ? await this.whoAmI().catch(() => null) : null
      }
      if (who) {
        sessionOk = true
        meta.account = who
        log(`Signed in as ${who}`)
        await this.syncFromSession(out, prev, log)
      } else {
        log('Not signed in. Click "Sign in" for LMS in Settings.')
        if (!this.hasCalendarLink()) {
          throw new AuthError('LMS sign-in expired. Open Settings and click "Sign in" again.')
        }
      }
    }

    const ics = this.store.getSecret(SECRET_ICS)
    if (ics) {
      try {
        await this.syncFromCalendarLink(ics, out, log, sessionOk)
      } catch (err) {
        log(`Calendar link failed: ${(err as Error).message}`)
        if (!sessionOk) throw err
      }
    }
    return out
  }

  // ---------------- session-based sync ----------------

  private async syncFromSession(out: SourceData, prev: SourceData, log: SyncLog): Promise<void> {
    // 1) Course sites
    const siteToCourse = new Map<string, Course>()
    try {
      const res = await getJson<Any>(this.ses, `${BASE}/direct/site.json?_limit=300`)
      const sites: Any[] = res.site_collection ?? []
      for (const s of sites) {
        const siteId: string = s.id ?? s.entityId
        const title: string = s.title ?? s.entityTitle ?? ''
        if (!siteId || siteId.startsWith('~') || !title) continue
        const isCourse = s.type === 'course' || !!parseCourseCode(title)
        if (!isCourse) continue
        const course = makeCourse(title, `site-${siteId}`, 'lms', {
          url: `${BASE}/portal/site/${siteId}`,
          instructor: s.contactName || undefined
        })
        siteToCourse.set(siteId, course)
      }
      // Keep only the current term if the titles mention terms
      out.courses = dedupeCourses([...siteToCourse.values()])
      log(`Courses: ${out.courses.length} (from ${sites.length} sites)`)
    } catch (err) {
      log(`Courses: failed (${(err as Error).message})`)
      if (err instanceof AuthError) throw err
    }
    const courseOf = (siteId?: string) => (siteId ? siteToCourse.get(siteId)?.id : undefined)
    const siteUrl = (siteId?: string) => (siteId ? `${BASE}/portal/site/${siteId}` : `${BASE}/portal`)

    // 2) Assignments (+ any marks attached to them)
    let assignmentsOk = false
    try {
      const res = await getJson<Any>(this.ses, `${BASE}/direct/assignment/my.json`)
      const list: Any[] = res.assignment_collection ?? []
      for (const a of list) {
        const due = toIso(a.dueTime ?? a.dueDate ?? a.dueTimeString ?? a.closeTime)
        if (!due) continue
        const siteId: string | undefined = a.context ?? a.siteId
        const subs: Any[] = Array.isArray(a.submissions) ? a.submissions : []
        const mine = subs[0]
        const submitted = subs.some((s) => s.submitted === true || s.userSubmission === true || !!s.dateSubmitted)
        const item: DeadlineItem = {
          id: `lms-a-${a.id}`,
          courseId: courseOf(siteId),
          title: a.title ?? 'Assignment',
          type: guessType(a.title ?? ''),
          due,
          source: 'lms',
          url: siteUrl(siteId),
          description: stripHtml(a.instructions).slice(0, 800) || undefined,
          submitted
        }
        out.items.push(item)

        const grade = mine?.grade ?? mine?.gradeDisplay
        const max = Number(a.gradeScaleMaxPoints ?? a.maxGradePoint ?? a.maxPoints)
        if (mine && (mine.graded || mine.returned) && grade != null && grade !== '') {
          const score = Number(String(grade).replace(/[^\d.]/g, ''))
          out.grades.push({
            id: `lms-ga-${a.id}`,
            courseId: courseOf(siteId) ?? '',
            title: a.title ?? 'Assignment',
            score: isNaN(score) ? null : score,
            max: max > 0 ? max : 100,
            releasedAt: firstSeen(prev, `lms-ga-${a.id}`),
            source: 'lms',
            url: siteUrl(siteId)
          })
        }
      }
      assignmentsOk = true
      log(`Assignments: ${out.items.length}`)
    } catch (err) {
      log(`Assignments: failed (${(err as Error).message})`)
    }

    // 3) Announcements (last 90 days, all sites)
    try {
      const res = await getJson<Any>(this.ses, `${BASE}/direct/announcement/user.json?n=100&d=90`)
      const list: Any[] = res.announcement_collection ?? []
      out.announcements = list.map(
        (a): Announcement => ({
          id: `lms-an-${a.id ?? a.announcementId ?? shortHash(a.title + a.createdOn)}`,
          courseId: courseOf(a.siteId),
          title: a.title ?? '(no title)',
          body: stripHtml(a.body).slice(0, 2000),
          author: a.createdByDisplayName ?? undefined,
          postedAt: toIso(a.createdOn) ?? new Date().toISOString(),
          source: 'lms',
          url: siteUrl(a.siteId)
        })
      )
      log(`Announcements: ${out.announcements.length}`)
    } catch (err) {
      log(`Announcements: failed (${(err as Error).message})`)
    }

    // 4) Per-course: gradebook + calendar
    const seenGrade = new Set(out.grades.map((g) => g.title + g.courseId))
    let gradeCount = 0
    let calCount = 0
    for (const [siteId, course] of siteToCourse) {
      try {
        const g = await getJson<Any>(this.ses, `${BASE}/direct/gradebook/site/${encodeURIComponent(siteId)}.json`)
        const items: Any[] = g.assignments ?? g.gradebookItems ?? g.items ?? []
        for (const it of items) {
          const title: string = it.itemName ?? it.name ?? 'Grade'
          const raw = it.grade ?? it.points ?? it.score
          if (raw == null || raw === '') continue
          const score = Number(String(raw).replace(/[^\d.]/g, ''))
          const max = Number(it.pointsPossible ?? it.points_possible ?? it.maxPoints ?? (it.grade != null ? it.points : undefined))
          if (seenGrade.has(title + course.id)) continue
          const id = `lms-g-${shortHash(siteId + title)}`
          out.grades.push({
            id,
            courseId: course.id,
            title,
            score: isNaN(score) ? null : score,
            max: max > 0 ? max : 100,
            weight: Number(it.weight) > 0 ? Number(it.weight) * (Number(it.weight) <= 1 ? 100 : 1) : undefined,
            releasedAt: firstSeen(prev, id),
            source: 'lms',
            url: siteUrl(siteId)
          } satisfies Grade)
          gradeCount++
        }
      } catch {
        /* gradebook not available for this course, that's normal */
      }

      try {
        const c = await getJson<Any>(this.ses, `${BASE}/direct/calendar/site/${encodeURIComponent(siteId)}.json`)
        const list: Any[] = c.calendar_collection ?? []
        for (const e of list) {
          const start = toIso(e.firstTime ?? e.start)
          if (!start) continue
          const type: string = (e.type ?? '').toLowerCase()
          const title: string = e.title ?? e.displayName ?? 'Event'
          if (assignmentsOk && (type === 'deadline' || e.assignmentId)) continue // already have it
          const id = `lms-cal-${e.eventId ?? shortHash(siteId + title + start)}`
          if (/exam|quiz|deadline/.test(type) || /\b(quiz|exam|mid\s*-?term|final)\b/i.test(title)) {
            out.items.push({
              id,
              courseId: course.id,
              title,
              type: type.includes('exam') ? 'exam' : type.includes('quiz') ? 'quiz' : guessType(title),
              due: start,
              source: 'lms',
              url: siteUrl(siteId),
              description: stripHtml(e.description).slice(0, 500) || undefined
            })
          } else {
            const duration = Number(e.duration) || 60 * 60_000
            out.events.push({
              id,
              title,
              start,
              end: new Date(new Date(start).getTime() + duration).toISOString(),
              location: e.location || undefined,
              courseId: course.id,
              source: 'lms',
              url: siteUrl(siteId)
            } satisfies CalendarEvent)
          }
          calCount++
        }
      } catch {
        /* calendar tool not enabled for this course */
      }
    }
    log(`Gradebook marks: ${gradeCount}, calendar entries: ${calCount}`)
  }

  // ---------------- iCal backup ----------------

  private async syncFromCalendarLink(url: string, out: SourceData, log: SyncLog, sessionOk: boolean): Promise<void> {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await res.text()
    if (!text.includes('BEGIN:VCALENDAR')) throw new Error('The link did not return a calendar')
    const parsed = parseIcs(text)

    const courseFor = (t: string) => {
      const code = parseCourseCode(t)
      if (!code) return undefined
      const id = `course:${code.key}`
      if (!out.courses.some((c) => c.id === id)) out.courses.push(makeCourse(code.code, code.key, 'lms'))
      return id
    }
    const { items, events } = icsToItems(parsed, 'lms', courseFor)

    // Don't duplicate things the session already found (same course + title + day)
    const key = (title: string, iso: string, courseId?: string) =>
      `${courseId ?? ''}|${title.toLowerCase().replace(/\W/g, '')}|${iso.slice(0, 10)}`
    const existing = new Set(out.items.map((i) => key(i.title, i.due, i.courseId)))
    const fresh = items.filter((i) => !existing.has(key(i.title, i.due, i.courseId)))
    out.items.push(...fresh)
    out.events.push(...events)
    log(`Calendar link: ${parsed.length} entries, ${fresh.length} new deadlines${sessionOk ? ' (on top of sign-in data)' : ''}`)
  }
}

/** Remember when we first saw a grade, so "new grade" stays accurate. */
function firstSeen(prev: SourceData, id: string): string {
  return prev.grades.find((g) => g.id === id)?.releasedAt ?? new Date().toISOString()
}

/** If you're in an old and a new section of the same course, keep one entry. */
function dedupeCourses(courses: Course[]): Course[] {
  const map = new Map<string, Course>()
  for (const c of courses) if (!map.has(c.id)) map.set(c.id, c)
  return [...map.values()]
}
