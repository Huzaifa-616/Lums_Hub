import { app, dialog, shell, type BrowserWindow } from 'electron'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Announcement, CalendarEvent, Course, CourseResource, DeadlineItem, Grade, SourceData } from '../../shared/types'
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
  persistSessionCookies,
  shortHash,
  silentSignIn,
  stripHtml,
  toIso
} from './common'
import { parseResilientGradebookHtml } from '../../shared/resilientParsers'
import {
  assessmentSeqOffsetMs,
  parseGradebookStatsAjax,
  type ParsedGradebookChartStats
} from '../../shared/gradeStats'
import { formatRichContent } from '../../shared/proseDeadlines'

/**
 * LUMS LMS runs on Sakai. Sakai's website loads its own data from JSON
 * addresses under /direct/..., using your normal login. After you sign in
 * through the LMS page, this source reads the same JSON with that login.
 */
const BASE = 'https://lms.lums.edu.pk'
const PARTITION = 'lms'
const SECRET_CREDS = 'lms.creds'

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

  private getSavedCreds(): { eid: string; pw: string } | null {
    for (const key of [SECRET_CREDS, 'lms.credentials', 'zambeel.creds']) {
      const raw = this.store.getSecret(key)
      if (!raw) continue
      try {
        const p = JSON.parse(raw)
        const eid = String(p?.eid ?? p?.username ?? '').split('@')[0].trim()
        const pw = String(p?.pw ?? p?.password ?? '')
        if (eid && pw) return { eid, pw }
      } catch {
        /* ignore */
      }
    }
    return null
  }

  isConnected(): boolean {
    return !!this.store.meta('lms').connected || !!this.getSavedCreds()
  }

  async probeExistingSession(): Promise<boolean> {
    if (this.isConnected()) {
      this.store.meta('lms').connected = true
      return true
    }
    const who = await this.whoAmI().catch(() => null)
    if (who) {
      const meta = this.store.meta('lms')
      meta.connected = true
      meta.account = who
      meta.lastError = undefined
      this.store.save()
      return true
    }
    return false
  }

  /** Who is signed in to LMS right now (null if nobody). */
  private async whoAmI(win?: BrowserWindow): Promise<string | null> {
    // 1. Check /direct/user/current.json (uncached) — returns empty id/eid when session is anonymous
    try {
      const u = await getJson<Any>(this.ses, `${BASE}/direct/user/current.json`)
      const id = u?.id || u?.eid
      if (id && id !== 'anonymous') {
        return (u.displayName as string) || (u.eid as string) || String(id)
      }
      // If /direct/user/current.json explicitly responded with empty id/eid, the session is NOT authenticated
      if (u && u.id === '' && u.eid === null) {
        return null
      }
    } catch {
      /* continue */
    }
    // 2. Fallback: check /direct/session/current.json (uncached)
    try {
      const s = await getJson<Any>(this.ses, `${BASE}/direct/session/current.json`)
      const id = s?.userId ?? s?.userEid
      if (id && id !== 'anonymous') {
        return (s.userDisplayName as string) || (s.userEid as string) || String(id)
      }
    } catch {
      /* continue */
    }
    // 3. Fallback: if a login window is open, inspect its live `window.portal` object
    if (win && !win.isDestroyed()) {
      try {
        const p = await win.webContents.executeJavaScript(
          `(() => {
            const p = window.portal;
            if (p && p.loggedIn && p.user && p.user.id) return p.user.eid || p.user.id;
            const logout = document.querySelector('#loginLink1[title*="Logout"], a[href*="/portal/logout"]');
            if (logout) return 'Signed in';
            return null;
          })()`
        )
        if (p) return String(p)
      } catch {
        /* ignore */
      }
    }
    return null
  }

  private check = async (win?: BrowserWindow) => {
    const who = await this.whoAmI(win)
    return who !== null
  }

  /** Log in directly via POST /portal/relogin (with /portal/xlogin fallback) using encrypted credentials. */
  async loginWithCredentials(username: string, password: string): Promise<string> {
    const eid = username.trim().split('@')[0].trim()
    if (!eid || !password) throw new Error('Please enter both your LUMS username and password.')

    // Verify network reachability BEFORE clearing cookies so offline wakeups never wipe valid cookies!
    try {
      await this.ses.fetch(`${BASE}/portal/login`, { credentials: 'include' })
    } catch {
      throw new Error('Network unreachable — will retry LMS sync automatically when online.')
    }

    await this.ses.clearStorageData({ storages: ['cookies'] }).catch(() => undefined)
    await this.ses.fetch(`${BASE}/portal/login`, { credentials: 'include' }).catch(() => undefined)

    const body = new URLSearchParams({ eid, pw: password, submit: 'Log in' }).toString()
    await this.ses.fetch(`${BASE}/portal/relogin`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'follow'
    }).catch(() => undefined)

    let who = await this.whoAmI()
    if (!who) {
      const xBody = new URLSearchParams({ eid, pw: password, submit: 'Log In' }).toString()
      await this.ses.fetch(`${BASE}/portal/xlogin`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: xBody,
        redirect: 'follow'
      }).catch(() => undefined)
      who = await this.whoAmI()
    }

    if (!who) {
      throw new Error('Invalid LUMS username or password (or LMS rejected the login).')
    }

    await persistSessionCookies(this.ses, 'lums.edu.pk')
    this.store.setSecret(SECRET_CREDS, JSON.stringify({ eid, pw: password }))
    const meta = this.store.meta('lms')
    meta.connected = true
    meta.account = who
    meta.lastError = undefined
    this.store.save()
    return who
  }

  async connect(): Promise<boolean> {
    const ok = await openSignInWindow({
      partitionId: PARTITION,
      url: `${BASE}/portal/login`,
      title: 'Sign in to LUMS LMS',
      check: this.check,
      parent: this.parent()
    })
    if (ok) {
      await persistSessionCookies(this.ses, 'lums.edu.pk')
      const meta = this.store.meta('lms')
      meta.connected = true
      meta.account = (await this.whoAmI().catch(() => null)) ?? 'Signed in'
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
    this.store.setSecret(SECRET_CREDS, null)
    this.store.save()
  }

  async sync(prev: SourceData, log: SyncLog): Promise<SourceData> {
    const meta = this.store.meta('lms')
    const out = emptySourceData()

    if (this.isConnected()) {
      meta.connected = true
      let who = await this.whoAmI().catch(() => null)
      let offlineFailure = false
      if (!who) {
        const creds = this.getSavedCreds()
        if (creds) {
          try {
            log('Session expired, re-authenticating with saved login…')
            who = await this.loginWithCredentials(creds.eid, creds.pw)
          } catch (e) {
            const msg = (e as Error).message || ''
            log(`Auto re-login: ${msg}`)
            if (!/invalid|rejected/i.test(msg)) offlineFailure = true
          }
        }
      }
      if (!who && !offlineFailure) {
        log('Session expired, trying to sign in again quietly…')
        const renewed = await silentSignIn({ partitionId: PARTITION, url: `${BASE}/portal/login`, check: this.check })
        who = renewed ? await this.whoAmI().catch(() => null) : null
      }
      if (who) {
        meta.account = who
        meta.lastError = undefined
        if (!this.store.state.settings.userName) {
          const cleanName = who.replace(/^\s*\d+\s+/, '').trim()
          if (cleanName && cleanName !== who) {
            this.store.state.settings.userName = cleanName
          }
        }
        await persistSessionCookies(this.ses, 'lums.edu.pk')
        log(`Signed in as ${who}`)
        await this.syncFromSession(out, prev, log)
      } else if (offlineFailure) {
        log('Offline — keeping cached LMS data until connection returns.')
        return prev
      } else {
        log('Not signed in. Click "Sign in" for LMS in Settings.')
        throw new AuthError('LMS sign-in expired. Open Settings and sign in to LMS again.')
      }
    }

    return out
  }

  // ---------------- session-based sync ----------------

  private async syncFromSession(out: SourceData, prev: SourceData, log: SyncLog): Promise<void> {
    // 1) Course sites
    const siteToCourse = new Map<string, Course>()
    const siteRawTitle = new Map<string, string>()
    try {
      const res = await getJson<Any>(this.ses, `${BASE}/direct/site.json?_limit=300`)
      const sites: Any[] = res.site_collection ?? []
      const allCandidateCourses: { siteId: string; rawTitle: string; course: Course; isCourseType: boolean }[] = []

      for (const s of sites) {
        const siteId: string = s.id ?? s.entityId
        const title: string = s.title ?? s.entityTitle ?? ''
        if (!siteId || siteId.startsWith('~') || siteId === '!error' || siteId === '!gateway' || !title) continue
        if (/^(my workspace|home|help|administration)$/i.test(title.trim())) continue
        const isCourseType =
          String(s.type ?? '').toLowerCase().includes('course') ||
          !!parseCourseCode(title) ||
          !!(s.props && (s.props['term'] || s.props['term_eid']))
        const course = makeCourse(title, `site-${siteId}`, 'lms', {
          url: `${BASE}/portal/site/${siteId}`,
          instructor: s.contactName || s.siteOwner?.userDisplayName || undefined
        })
        allCandidateCourses.push({ siteId, rawTitle: title, course, isCourseType })
      }

      // Prefer sites that look like courses; if none matched, include all non-workspace sites so courses are never empty
      const chosen = allCandidateCourses.some((c) => c.isCourseType)
        ? allCandidateCourses.filter((c) => c.isCourseType)
        : allCandidateCourses

      for (const { siteId, rawTitle, course } of chosen) {
        siteToCourse.set(siteId, course)
        siteRawTitle.set(siteId, rawTitle)
      }

      // Fallback: if /direct/site.json returned 0 sites, scrape the portal HTML navigation for /portal/site/<id> links
      if (siteToCourse.size === 0) {
        const portalRes = await this.ses.fetch(`${BASE}/portal`, { credentials: 'include' })
        const html = await portalRes.text()
        const re = /<a\b[^>]*href=["'](?:https?:\/\/lms\.lums\.edu\.pk)?\/portal\/site\/([^"'/?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi
        let m: RegExpExecArray | null
        while ((m = re.exec(html)) !== null) {
          const [, siteId, inner] = m
          if (siteId.startsWith('~') || siteId.startsWith('!') || siteToCourse.has(siteId)) continue
          const title = stripHtml(inner).replace(/\s+/g, ' ').trim()
          if (!title || /^(home|my workspace|overview|profile)$/i.test(title)) continue
          siteToCourse.set(
            siteId,
            makeCourse(title, `site-${siteId}`, 'lms', {
              url: `${BASE}/portal/site/${siteId}`
            })
          )
          siteRawTitle.set(siteId, title)
        }
      }

      out.courses = dedupeCourses(
        [...siteToCourse.entries()].map(([siteId, course]) => ({
          course,
          rawTitle: siteRawTitle.get(siteId) ?? ''
        }))
      )
      log(`Courses: ${out.courses.length} (from ${siteToCourse.size} sites)`)
    } catch (err) {
      log(`Courses: failed (${(err as Error).message})`)
      if (err instanceof AuthError) throw err
    }

    const ensureCourseForSite = (siteId?: string, siteTitle?: string): string | undefined => {
      if (!siteId || siteId.startsWith('~') || siteId.startsWith('!')) return undefined
      const existing = siteToCourse.get(siteId)
      if (existing) return existing.id
      if (siteTitle) {
        const c = makeCourse(siteTitle, `site-${siteId}`, 'lms', {
          url: `${BASE}/portal/site/${siteId}`
        })
        siteToCourse.set(siteId, c)
        siteRawTitle.set(siteId, siteTitle)
        if (!out.courses.some((x) => x.id === c.id)) out.courses.push(c)
        return c.id
      }
      return undefined
    }

    const siteUrl = (siteId?: string) => (siteId ? `${BASE}/portal/site/${siteId}` : `${BASE}/portal`)

    // Discover tool page URLs per site (GradebookNG, Assignments, Tests & Quizzes)
    const siteTools = new Map<string, Map<string, string>>()
    const siteDirectTools = new Map<string, Map<string, string>>()
    for (const siteId of siteToCourse.keys()) {
      try {
        const pages = await getJson<Any[]>(this.ses, `${BASE}/direct/site/${encodeURIComponent(siteId)}/pages.json`)
        const toolsMap = new Map<string, string>()
        const directMap = new Map<string, string>()
        if (Array.isArray(pages)) {
          for (const p of pages) {
            for (const t of p.tools ?? []) {
              if (t?.toolId && t?.url) {
                const u = String(t.url)
                toolsMap.set(String(t.toolId), u.startsWith('http') ? u : `${BASE}${u}`)
              }
              if (t?.toolId && t?.id) {
                directMap.set(String(t.toolId), `${BASE}/portal/site/${siteId}/tool/${String(t.id)}/`)
              }
            }
          }
        }
        siteTools.set(siteId, toolsMap)
        siteDirectTools.set(siteId, directMap)
      } catch {
        /* ignore */
      }
    }

    const toolUrl = (siteId: string | undefined, toolId: string): string => {
      if (!siteId) return `${BASE}/portal`
      return siteTools.get(siteId)?.get(toolId) ?? siteUrl(siteId)
    }

    const normTitle = (s: string) =>
      s
        .replace(/^\s*due\s*:?\s*/i, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '')
    const hasItem = (courseId: string | undefined, title: string) => {
      const nt = normTitle(title)
      return out.items.some((i) => i.courseId === courseId && normTitle(i.title) === nt)
    }

    // 2) Assignments (+ any marks attached to them) from /direct/assignment/my.json and per-site fallback
    let assignmentsOk = false
    const seenAssignmentIds = new Set<string>()
    const isSubSubmitted = (s: Any | undefined, topStatus?: unknown): boolean => {
      const st = String(s?.status ?? topStatus ?? '').trim()
      if (st) {
        if (/\b((not|un)\s*-?\s*submitted|not\s+started|draft|in\s+progress|open)\b/i.test(st)) {
          return false
        }
        if (/\b(submitted|returned|graded)\b/i.test(st)) {
          return true
        }
      }
      if (s?.submitted === true) {
        const ep = Number(s?.dateSubmittedEpochSeconds ?? 0)
        if (ep > 0) return true
        const iso = toIso(s?.dateSubmitted)
        if (iso && new Date(iso).getFullYear() >= 2020) return true
      }
      return false
    }

    const ingestAssignments = (list: Any[], fallbackSiteId?: string) => {
      for (const a of list) {
        const rawId = String(a.id ?? a.entityId ?? '')
        if (!rawId || seenAssignmentIds.has(rawId)) continue
        seenAssignmentIds.add(rawId)
        const due = toIso(a.dueTime ?? a.dueDate ?? a.dueTimeString ?? a.closeTime)
        if (!due) continue
        const siteId: string | undefined = a.context ?? a.siteId ?? fallbackSiteId
        const courseId = ensureCourseForSite(siteId, a.contextName ?? a.siteTitle)
        const subs: Any[] = Array.isArray(a.submissions) ? a.submissions : []
        const mine = subs[0]
        const grade = mine?.grade ?? mine?.gradeDisplay
        const isGraded = !!(mine && (mine.graded || mine.returned) && grade != null && String(grade).trim() !== '' && /\d/.test(String(grade)))
        const submitted = isGraded || subs.some((s) => isSubSubmitted(s, a.status)) || isSubSubmitted(undefined, a.status)
        let title = String(a.title ?? 'Assignment').trim()
        const rawSite = siteId ? (siteRawTitle.get(siteId) ?? '') : ''
        const secTag = /\brecitation\b/i.test(rawSite) ? 'Recitation' : /\b(lab|laboratory)\b/i.test(rawSite) ? 'Lab' : ''
        if (secTag && hasItem(courseId, title) && !new RegExp(`\\b${secTag}\\b`, 'i').test(title)) {
          title = `${secTag} · ${title}`
        }
        const richAssign = formatRichContent(a.instructions, a.attachments, BASE)
        const item: DeadlineItem = {
          id: `lms-a-${rawId}`,
          courseId,
          title,
          type: guessType(title),
          due,
          source: 'lms',
          url: toolUrl(siteId, 'sakai.assignment.grades'),
          description: richAssign.text || undefined,
          links: richAssign.links.length > 0 ? richAssign.links : undefined,
          submitted
        }
        out.items.push(item)

        const max = Number(a.gradeScaleMaxPoints ?? a.maxGradePoint ?? a.maxPoints)
        if (isGraded) {
          const score = Number(String(grade).replace(/[^\d.]/g, ''))
          const returnedIso =
            toIso(mine?.dateReturned ?? mine?.dateReturnedEpochSeconds ?? mine?.timeLastModified ?? a.timeLastModified) ??
            (Date.parse(due) <= Date.now() ? due : undefined)
          const gTitle = (a.title ?? 'Assignment').trim()
          out.grades.push({
            id: `lms-ga-${rawId}`,
            courseId: courseId ?? '',
            title: gTitle,
            score: isNaN(score) ? null : score,
            max: max > 0 ? max : 100,
            releasedAt: firstSeen(prev, `lms-ga-${rawId}`, returnedIso, courseId, gTitle),
            source: 'lms',
            url: toolUrl(siteId, 'sakai.assignment.grades')
          })
        }
      }
    }

    try {
      const res = await getJson<Any>(this.ses, `${BASE}/direct/assignment/my.json`)
      ingestAssignments(res.assignment_collection ?? [])
      assignmentsOk = true
    } catch (err) {
      log(`Assignments (my): failed (${(err as Error).message})`)
    }

    // Parallel per-site Assignments
    await Promise.all(
      Array.from(siteToCourse.keys()).map(async (siteId) => {
        try {
          const res = await getJson<Any>(this.ses, `${BASE}/direct/assignment/site/${encodeURIComponent(siteId)}.json`)
          ingestAssignments(res.assignment_collection ?? [], siteId)
          assignmentsOk = true
        } catch {
          /* site may not use assignments */
        }
      })
    )

    // 3) Tests & Quizzes (Samigo: /direct/sam_pub/context/{siteId}.json) — parallel across courses
    let quizCount = 0
    await Promise.all(
      Array.from(siteToCourse.entries()).map(async ([siteId, course]) => {
        try {
          const res = await getJson<Any>(this.ses, `${BASE}/direct/sam_pub/context/${encodeURIComponent(siteId)}.json`)
          const list: Any[] = res.sam_pub_collection ?? []
          if (list.length === 0) return

          const submittedTitles = new Set<string>()
          const samUrl = siteTools.get(siteId)?.get('sakai.samigo')
          if (samUrl) {
            try {
              const samHtml = await (await this.ses.fetch(samUrl, { credentials: 'include', cache: 'no-store' })).text()
              const tables = samHtml.match(/<table[\s\S]*?<\/table>/gi) ?? []
              for (const tbl of tables.slice(1)) {
                const cells = tbl.match(/<td[^>]*>([\s\S]*?)<\/td>/gi) ?? []
                for (const cell of cells) {
                  const t = stripHtml(cell).trim()
                  if (t) submittedTitles.add(normTitle(t))
                }
              }
            } catch {
              /* ignore */
            }
          }

          for (const q of list) {
            const title = String(q.title ?? 'Quiz').trim()
            const due = toIso(q.dueDate ?? q.lateHandlingDate ?? q.retractDate)
            if (!due) continue
            if (hasItem(course.id, title)) continue
            const pubId = q.publishedAssessmentId ?? q.id ?? shortHash(siteId + title)
            const submitted = submittedTitles.has(normTitle(title))
            const richQuiz = formatRichContent(q.description ?? q.comments, q.attachments, BASE)
            out.items.push({
              id: `lms-sam-${siteId}-${pubId}`,
              courseId: course.id,
              title,
              type: guessType(title),
              due,
              source: 'lms',
              url: samUrl ?? siteUrl(siteId),
              description: richQuiz.text || undefined,
              links: richQuiz.links.length > 0 ? richQuiz.links : undefined,
              submitted
            })
            quizCount++
          }
        } catch {
          /* Samigo not used in this site */
        }
      })
    )
    log(`Assignments & quizzes: ${out.items.length} (${quizCount} from Tests & Quizzes)`)

    // 4) Announcements (user synoptic feed + parallel per-site fallback)
    const seenAnnIds = new Set<string>()
    const ingestAnnouncements = (list: Any[], fallbackSiteId?: string) => {
      for (const a of list) {
        const sId = String(a.siteId ?? fallbackSiteId ?? '')
        if (!sId || sId.startsWith('!')) continue
        const id = `lms-an-${a.id ?? a.announcementId ?? shortHash(String(a.title) + String(a.createdOn))}`
        if (seenAnnIds.has(id)) continue
        seenAnnIds.add(id)
        const courseId = ensureCourseForSite(sId, a.siteTitle)
        const richAnn = formatRichContent(a.body, a.attachments, BASE)
        out.announcements.push({
          id,
          courseId,
          title: a.title ?? '(no title)',
          body: richAnn.text.slice(0, 12_000),
          links: richAnn.links.length > 0 ? richAnn.links : undefined,
          author: a.createdByDisplayName ?? undefined,
          postedAt: toIso(a.createdOn) ?? new Date().toISOString(),
          source: 'lms',
          url: toolUrl(sId, 'sakai.announcements')
        })
      }
    }
    try {
      const res = await getJson<Any>(this.ses, `${BASE}/direct/announcement/user.json?n=100&d=90`)
      ingestAnnouncements(res.announcement_collection ?? [])
    } catch (err) {
      log(`Announcements (user): failed (${(err as Error).message})`)
    }
    await Promise.all(
      Array.from(siteToCourse.keys()).map(async (siteId) => {
        try {
          const res = await getJson<Any>(this.ses, `${BASE}/direct/announcement/site/${encodeURIComponent(siteId)}.json?n=30`)
          ingestAnnouncements(res.announcement_collection ?? [], siteId)
        } catch {
          /* announcements tool not enabled on this site */
        }
      })
    )
    log(`Announcements: ${out.announcements.length}`)

    // 5) Per-course: GradebookNG HTML (#gradeSummaryTable) + /direct/gradebook fallback + Calendar
    const prevGradeById = new Map(prev.grades.map((g) => [g.id, g]))
    const copyChartStats = (target: Grade, src?: Grade) => {
      if (!src?.totalGraded) return
      if (target.classAverage === undefined) {
        target.classAverage = src.classAverage
        target.stdDev = src.stdDev
        target.median = src.median
        target.statsFromChart = src.statsFromChart
      }
      target.totalGraded = src.totalGraded
      target.topPercent = src.topPercent
      target.strictlyAboveCount = src.strictlyAboveCount
      target.sameBracketCount = src.sameBracketCount
      target.bracketLabel = src.bracketLabel
    }
    const applyChartStats = (target: Grade, stats: ParsedGradebookChartStats) => {
      if (target.classAverage === undefined || target.statsFromChart) {
        target.classAverage = stats.classAverage
        target.stdDev = stats.stdDev
        target.median = stats.median
        target.statsFromChart = true
      }
      target.totalGraded = stats.totalGraded
      target.topPercent = stats.topPercent
      target.strictlyAboveCount = stats.strictlyAboveCount
      target.sameBracketCount = stats.sameBracketCount
      target.bracketLabel = stats.bracketLabel
    }

    const seenGrade = new Map<string, Grade>()
    for (const g of out.grades) {
      copyChartStats(g, prevGradeById.get(g.id))
      seenGrade.set(`${g.courseId}|${normTitle(g.title)}`, g)
    }
    let gradeCount = out.grades.length
    let calCount = 0

    await Promise.all(
      Array.from(siteToCourse.entries()).map(async ([siteId, course]) => {
      // 5a) Gradebook tool page (3-layer resilient parser: GradebookNG #gradeSummaryTable -> Generic header table -> REST)
      const gbUrl =
        siteTools.get(siteId)?.get('sakai.gradebookng') ??
        siteTools.get(siteId)?.get('sakai.gradebook.gwt.rpc') ??
        siteTools.get(siteId)?.get('sakai.gradebook.tool')
      const directGbToolUrl =
        siteDirectTools.get(siteId)?.get('sakai.gradebookng') ??
        siteDirectTools.get(siteId)?.get('sakai.gradebook.gwt.rpc') ??
        siteDirectTools.get(siteId)?.get('sakai.gradebook.tool')
      let parsedNg = false
      if (gbUrl || directGbToolUrl) {
        try {
          // Fetch direct `/portal/site/<siteId>/tool/<placementId>` first so Wicket's `./gradebook?...` AJAX links resolve directly to ToolServlet!
          let activeGbUrl = directGbToolUrl ?? gbUrl!
          let gbRes = await this.ses.fetch(activeGbUrl, { credentials: 'include', cache: 'no-store' })
          if (gbRes.url) activeGbUrl = gbRes.url
          let html = await gbRes.text()
          let parsed = parseResilientGradebookHtml(html, activeGbUrl)
          if (!parsed.some((c) => c.rows.length > 0) && gbUrl && activeGbUrl !== gbUrl) {
            activeGbUrl = gbUrl
            gbRes = await this.ses.fetch(activeGbUrl, { credentials: 'include', cache: 'no-store' })
            if (gbRes.url) activeGbUrl = gbRes.url
            html = await gbRes.text()
            parsed = parseResilientGradebookHtml(html, activeGbUrl)
          }
          if (!parsed.some((c) => c.rows.length > 0)) {
            const iframeMatch = html.match(/<iframe[^>]+src=["']([^"']*tool[^"']+)["']/i)
            if (iframeMatch?.[1]) {
              activeGbUrl = new URL(iframeMatch[1], activeGbUrl).toString()
              gbRes = await this.ses.fetch(activeGbUrl, { credentials: 'include', cache: 'no-store' })
              if (gbRes.url) activeGbUrl = gbRes.url
              html = await gbRes.text()
              parsed = parseResilientGradebookHtml(html, activeGbUrl)
            }
          }
          if (parsed.some((c) => c.rows.length > 0)) {
            parsedNg = true
            const pendingStatsQueue: { grade: Grade; ajaxUrl: string; wicketBaseUrl?: string }[] = []
            const maybeQueueStats = (g: Grade, ajaxUrl?: string, wicketBaseUrl?: string) => {
              if (!ajaxUrl || g.score === null || g.max <= 0) return
              const prevG = prevGradeById.get(g.id)
              if (prevG?.totalGraded && prevG.score === g.score) {
                copyChartStats(g, prevG)
                const ageMs = Date.now() - Date.parse(g.releasedAt)
                if (Number.isFinite(ageMs) && ageMs > 3 * 24 * 3600_000) return
              }
              pendingStatsQueue.push({ grade: g, ajaxUrl, wicketBaseUrl })
            }

            for (const cat of parsed) {
              // Add any gradebook items that have a due date to out.items if not already present
              for (const row of cat.rows) {
                if (row.dueMs > 0 && !hasItem(course.id, row.title)) {
                  const dueIso = toIso(row.dueMs)
                  if (dueIso) {
                    out.items.push({
                      id: `lms-gbi-${shortHash(siteId + row.title)}`,
                      courseId: course.id,
                      title: row.title,
                      type: guessType(row.title),
                      due: dueIso,
                      source: 'lms',
                      url: gbUrl,
                      submitted: row.score !== null || row.dueMs < Date.now() - 5 * 24 * 3600_000
                    })
                  }
                }
                // If this item has a score, mark any matching DeadlineItem as submitted
                if (row.score !== null) {
                  const nt = normTitle(row.title)
                  for (const it of out.items) {
                    if (it.courseId === course.id && normTitle(it.title) === nt) {
                      it.submitted = true
                    }
                  }
                }
              }

              const gradedRows = cat.rows.filter((r) => r.score !== null && r.max > 0)
              if (gradedRows.length === 0) continue

              // Collapse multi-row Attendance categories (like Lec3..Lec22) into a single clean summary grade row
              if (/^attendance$/i.test(cat.name) && gradedRows.length > 1) {
                const sumScore = gradedRows.reduce((acc, r) => acc + (r.score ?? 0), 0)
                const sumMax = gradedRows.reduce((acc, r) => acc + r.max, 0)
                const title = `Attendance (${gradedRows.length} classes)`
                const key = `${course.id}|${normTitle(title)}`
                if (!seenGrade.has(key)) {
                  const id = `lms-g-${shortHash(siteId + 'attendance')}`
                  const g: Grade = {
                    id,
                    courseId: course.id,
                    title,
                    score: Math.round(sumScore * 100) / 100,
                    max: Math.round(sumMax * 100) / 100,
                    weight: cat.weightPct,
                    releasedAt: firstSeen(prev, id, undefined, course.id, title),
                    source: 'lms',
                    url: gbUrl
                  }
                  out.grades.push(g)
                  seenGrade.set(key, g)
                  gradeCount++
                }
                continue
              }

              const countedRows = gradedRows.filter((r) => !r.notCounted)
              const perItemWeight =
                cat.weightPct && countedRows.length > 0
                  ? Math.round((cat.weightPct / countedRows.length) * 100) / 100
                  : undefined

              for (const row of gradedRows) {
                const itemWeight = row.notCounted ? undefined : (row.weightPct ?? perItemWeight)
                const key = `${course.id}|${normTitle(row.title)}`
                const existing = seenGrade.get(key)
                if (existing) {
                  if (existing.weight === undefined && itemWeight !== undefined) {
                    existing.weight = itemWeight
                  }
                  maybeQueueStats(existing, row.statsAjaxUrl, row.wicketBaseUrl)
                  continue
                }
                const id = `lms-g-${shortHash(siteId + row.title)}`
                const g: Grade = {
                  id,
                  courseId: course.id,
                  title: row.title,
                  score: row.score,
                  max: row.max,
                  weight: itemWeight,
                  classAverage: row.mean,
                  stdDev: row.sd,
                  median: row.median,
                  releasedAt: firstSeen(
                    prev,
                    id,
                    row.dueMs > 0 && row.dueMs < Date.now() ? toIso(row.dueMs) : undefined,
                    course.id,
                    row.title
                  ),
                  source: 'lms',
                  url: gbUrl
                }
                out.grades.push(g)
                seenGrade.set(key, g)
                gradeCount++
                maybeQueueStats(g, row.statsAjaxUrl, row.wicketBaseUrl)
              }
            }

            // Sequentially query Wicket AJAX statistics links on this Gradebook page (avoids Wicket page-lock collision)
            for (const q of pendingStatsQueue) {
              try {
                const baseHdr = q.wicketBaseUrl ?? new URL(activeGbUrl).pathname.replace(/^\//, '')
                const ajaxRes = await this.ses.fetch(q.ajaxUrl, {
                  credentials: 'include',
                  cache: 'no-store',
                  headers: {
                    'Wicket-Ajax': 'true',
                    'Wicket-Ajax-BaseURL': baseHdr,
                    Accept: 'application/xml, text/xml, */*; q=0.01',
                    'X-Requested-With': 'XMLHttpRequest'
                  }
                })
                if (ajaxRes.ok) {
                  const xmlText = await ajaxRes.text()
                  const chartStats = parseGradebookStatsAjax(xmlText, q.grade.score, q.grade.max)
                  if (chartStats) applyChartStats(q.grade, chartStats)
                }
              } catch {
                /* keep cached stats if any */
              }
            }
          }
        } catch {
          /* ignore */
        }
      }

      // 5b) Fallback: /direct/gradebook/site/{siteId}.json
      if (!parsedNg) {
        try {
          const g = await getJson<Any>(this.ses, `${BASE}/direct/gradebook/site/${encodeURIComponent(siteId)}.json`)
          const items: Any[] = g.assignments ?? g.gradebookItems ?? g.items ?? []
          for (const it of items) {
            const title: string = String(it.itemName ?? it.name ?? 'Grade').trim()
            const raw = it.grade ?? it.points ?? it.score
            if (raw == null || raw === '') continue
            const score = Number(String(raw).replace(/[^\d.]/g, ''))
            const max = Number(it.pointsPossible ?? it.points_possible ?? it.maxPoints ?? (it.grade != null ? it.points : undefined))
            const key = `${course.id}|${normTitle(title)}`
            if (seenGrade.has(key)) continue
            const id = `lms-g-${shortHash(siteId + title)}`
            const gradeObj: Grade = {
              id,
              courseId: course.id,
              title,
              score: isNaN(score) ? null : score,
              max: max > 0 ? max : 100,
              weight: Number(it.weight) > 0 ? Number(it.weight) * (Number(it.weight) <= 1 ? 100 : 1) : undefined,
              releasedAt: firstSeen(prev, id, toIso(it.dueDate), course.id, title),
              source: 'lms',
              url: siteUrl(siteId)
            }
            out.grades.push(gradeObj)
            seenGrade.set(key, gradeObj)
            gradeCount++
          }
        } catch {
          /* gradebook REST endpoint not implemented or disabled */
        }
      }

      // 5c) Per-site Calendar
      try {
        const c = await getJson<Any>(this.ses, `${BASE}/direct/calendar/site/${encodeURIComponent(siteId)}.json`)
        const list: Any[] = c.calendar_collection ?? []
        for (const e of list) {
          const start = toIso(e.firstTime ?? e.start)
          if (!start) continue
          const type: string = (e.type ?? '').toLowerCase()
          const rawTitle: string = (e.title ?? e.displayName ?? 'Event').trim()
          const isDuePrefix = /^\s*due\s*:?\s+/i.test(rawTitle)
          const title = rawTitle.replace(/^\s*due\s*:?\s+/i, '').trim() || rawTitle
          if (assignmentsOk && (type === 'deadline' || e.assignmentId || isDuePrefix) && hasItem(course.id, title)) continue
          const id = `lms-cal-${e.eventId ?? shortHash(siteId + title + start)}`
          if (
            isDuePrefix ||
            /exam|quiz|deadline/.test(type) ||
            /\b(quiz|exam|mid\s*-?term|final|lab|assignment|pset|problem\s*set|homework|hw|project|report|essay|proposal|presentation|worksheet|submission|test)\b/i.test(
              title
            )
          ) {
            if (!hasItem(course.id, title)) {
              const gradedAlready = seenGrade.has(`${course.id}|${normTitle(title)}`)
              out.items.push({
                id,
                courseId: course.id,
                title,
                type: type.includes('exam') ? 'exam' : type.includes('quiz') ? 'quiz' : guessType(title),
                due: start,
                source: 'lms',
                url: siteUrl(siteId),
                description: stripHtml(e.description).slice(0, 500) || undefined,
                submitted: gradedAlready
              })
            }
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

      // 5d) Per-site Resources (/direct/content/site/{siteId}.json + sakai.resources fallback)
      const rawSiteName = siteRawTitle.get(siteId) ?? ''
      const isRecitationSite = /\brecitation\b/i.test(rawSiteName)
      const isLabSite = /\blab\b/i.test(rawSiteName)
      const sitePrefix = isRecitationSite ? 'Recitation' : isLabSite ? 'Lab' : ''
      let siteResCount = 0

      try {
        const res = await getJson<Any>(this.ses, `${BASE}/direct/content/site/${encodeURIComponent(siteId)}.json`)
        const list: Any[] = res.content_collection ?? []
        for (const it of list) {
          const typeStr = String(it.type ?? '')
          const url = String(it.url ?? '').trim()
          if (!url || url.endsWith('/')) continue
          if (typeStr === 'org.sakaiproject.content.types.folder' || typeStr === 'collection') continue
          if (Number(it.numChildren) > 0) continue
          if (it.hidden === true || it.visible === false) continue

          const rawUrlName = decodeURIComponent(url.split('/').pop() || 'File')
          const title = String(it.title ?? '').trim() || rawUrlName
          const folder = extractResourceFolder(String(it.container ?? ''), url, siteId, sitePrefix)
          const id = `lms-res-${shortHash(url)}`
          if (out.resources.some((r) => r.id === id)) continue

          out.resources.push({
            id,
            courseId: course.id,
            title,
            folder,
            url,
            mimeType: typeStr || guessMimeFromUrl(url),
            size: typeof it.size === 'number' && it.size > 0 ? it.size : undefined,
            updatedAt: parseSakaiContentDate(it.modifiedDate ?? it.createdDate ?? it.lastModified),
            source: 'lms'
          })
          siteResCount++
        }
      } catch {
        /* content endpoint disabled or empty */
      }

      // Fallback: if /direct/content returned 0 files, check sakai.resources tool HTML
      if (siteResCount === 0) {
        const resUrl = siteTools.get(siteId)?.get('sakai.resources')
        if (resUrl) {
          try {
            const html = await (await this.ses.fetch(resUrl, { credentials: 'include', cache: 'no-store' })).text()
            const linkRe = /<a\b[^>]*href=["'](https?:\/\/lms\.lums\.edu\.pk\/access\/content\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
            let m: RegExpExecArray | null
            while ((m = linkRe.exec(html)) !== null) {
              const [, fileUrl, inner] = m
              if (fileUrl.endsWith('/')) continue
              const label = stripHtml(inner).replace(/\s+/g, ' ').trim() || decodeURIComponent(fileUrl.split('/').pop() || 'File')
              const id = `lms-res-${shortHash(fileUrl)}`
              if (out.resources.some((r) => r.id === id)) continue
              out.resources.push({
                id,
                courseId: course.id,
                title: label,
                folder: extractResourceFolder('', fileUrl, siteId, sitePrefix),
                url: fileUrl,
                mimeType: guessMimeFromUrl(fileUrl),
                source: 'lms'
              })
            }
          } catch {
            /* ignore */
          }
        }
      }
      })
    )
    log(`Gradebook marks: ${gradeCount}, resources: ${out.resources.length}, calendar entries: ${calCount}`)
  }

  // ---------------- Authenticated Resource Open / Download ----------------

  private async fetchResourceBuffer(url: string): Promise<Buffer> {
    const attemptFetch = async () => {
      const res = await this.ses.fetch(url, { credentials: 'include', redirect: 'follow' })
      const ct = (res.headers.get('content-type') || '').toLowerCase()
      const redirectedToLogin = res.url.includes('/portal/login') || res.url.includes('/portal/relogin')
      const looksLikeLoginHtml =
        ct.includes('text/html') && !/\.html?($|\?)/i.test(url) && !url.includes('/content/group/')
      if (res.status === 401 || res.status === 403 || redirectedToLogin || looksLikeLoginHtml) {
        return null
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading resource`)
      const ab = await res.arrayBuffer()
      const buf = Buffer.from(ab)
      // Check if Sakai returned a login page HTML instead of a binary document
      if (ct.includes('text/html') && !/\.html?($|\?)/i.test(url)) {
        const head = buf.slice(0, 600).toString('utf-8')
        if (/portal\/relogin|eid|sakai/i.test(head)) return null
      }
      return buf
    }

    let buf = await attemptFetch()
    if (!buf) {
      // Re-authenticate with saved credentials or silent sign-in and retry once
      const rawCreds = this.store.getSecret(SECRET_CREDS)
      if (rawCreds) {
        try {
          const { eid, pw } = JSON.parse(rawCreds) as { eid: string; pw: string }
          await this.loginWithCredentials(eid, pw)
        } catch {
          /* ignore */
        }
      } else {
        await silentSignIn({ partitionId: PARTITION, url: `${BASE}/portal/login`, check: this.check })
      }
      buf = await attemptFetch()
    }
    if (!buf) {
      throw new Error('Could not download file — please sign in to LMS in Settings and try again.')
    }
    return buf
  }

  async ensureCachedResource(resource: CourseResource): Promise<{ filePath: string; fileName: string; mimeType: string }> {
    const cacheDir = join(
      app.getPath('userData'),
      'ResourcesCache',
      resource.courseId.replace(/[^a-zA-Z0-9_-]/g, '_')
    )
    if (!existsSync(cacheDir)) mkdirSync(cacheDir, { recursive: true })
    const fileName = buildSafeFileName(resource.title, resource.url, resource.mimeType)
    const destPath = join(cacheDir, fileName)

    if (!existsSync(destPath) || statSync(destPath).size === 0) {
      const buf = await this.fetchResourceBuffer(resource.url)
      writeFileSync(destPath, buf)
    }

    return {
      filePath: destPath,
      fileName,
      mimeType: resource.mimeType || guessMimeFromUrl(fileName)
    }
  }

  async openResource(resource: CourseResource): Promise<string> {
    if (resource.url === BASE) {
      await shell.openExternal(resource.url)
      return resource.url
    }
    const { filePath: destPath } = await this.ensureCachedResource(resource)

    const err = await shell.openPath(destPath)
    if (err) {
      // If no default app is associated, reveal the downloaded file in Windows Explorer
      shell.showItemInFolder(destPath)
    }
    return destPath
  }

  async downloadResource(resource: CourseResource, parentWin: BrowserWindow | null): Promise<string | null> {
    const fileName = buildSafeFileName(resource.title, resource.url, resource.mimeType)
    const defaultPath = join(app.getPath('downloads'), fileName)
    const saveRes = parentWin
      ? await dialog.showSaveDialog(parentWin, { title: 'Save LMS Resource', defaultPath })
      : await dialog.showSaveDialog({ title: 'Save LMS Resource', defaultPath })
    if (saveRes.canceled || !saveRes.filePath) return null

    const buf = await this.fetchResourceBuffer(resource.url)
    writeFileSync(saveRes.filePath, buf)
    shell.showItemInFolder(saveRes.filePath)
    return saveRes.filePath
  }
}

/** Remember when we first saw a grade; on initial undated course sync, baseline by natural assessment sequence instead of stamping all rows with `now()`. */
function firstSeen(prev: SourceData, id: string, fallbackIso?: string, courseId?: string, title?: string): string {
  const existing = prev.grades.find((g) => g.id === id)
  if (existing?.releasedAt) return existing.releasedAt
  if (fallbackIso) return fallbackIso
  const courseHadPriorGrades = courseId ? prev.grades.some((g) => g.courseId === courseId) : prev.grades.length > 0
  if (courseHadPriorGrades) {
    return new Date().toISOString()
  }
  const baseMs = Date.now() - 12 * 86400_000 + (title ? assessmentSeqOffsetMs(title) : 0)
  return new Date(Math.min(Date.now() - 60_000, baseMs)).toISOString()
}

/**
 * If a course has both a Lecture site and a Laboratory/Recitation site (e.g. CS 100 S2-Lecture
 * and CS 100 L2-Laboratory, or PHY 101 S2-Lecture and PHY 101 R2-Recitation), keep one course
 * entry and prefer the Lecture site for the primary title, instructor, and link.
 */
function dedupeCourses(entries: { course: Course; rawTitle: string }[]): Course[] {
  const rank = (raw: string) => {
    if (/\blecture\b/i.test(raw)) return 2
    if (/\b(lab|laboratory|recitation|tutorial)\b/i.test(raw)) return 0
    return 1
  }
  const map = new Map<string, { course: Course; rawTitle: string }>()
  for (const entry of entries) {
    const prev = map.get(entry.course.id)
    if (!prev || rank(entry.rawTitle) > rank(prev.rawTitle)) {
      map.set(entry.course.id, entry)
    }
  }
  return [...map.values()].map((e) => e.course)
}

function extractResourceFolder(container: string, url: string, siteId: string, sitePrefix: string): string {
  let rawPath = container
  if (!rawPath && url) {
    const idx = url.indexOf(`/group/${siteId}/`)
    if (idx >= 0) {
      const after = url.slice(idx + `/group/${siteId}/`.length)
      const parts = after.split('/')
      parts.pop() // remove filename
      rawPath = parts.join('/')
    }
  }
  const cleaned = rawPath
    .replace(/^.*\/content\/group\/[^/]+\/?/i, '')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg).trim()
      } catch {
        return seg.trim()
      }
    })
    .filter(Boolean)

  if (sitePrefix && cleaned.length === 0) return sitePrefix
  if (sitePrefix && !cleaned[0].toLowerCase().includes(sitePrefix.toLowerCase())) {
    return [sitePrefix, ...cleaned].join(' / ')
  }
  return cleaned.join(' / ')
}

function parseSakaiContentDate(v: unknown): string | undefined {
  if (!v) return undefined
  if (typeof v === 'string') {
    // Sakai content dates often look like "20261110143022000" (YYYYMMDDHHmmssSSS)
    const m = v.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/)
    if (m) {
      const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`)
      if (!isNaN(d.getTime())) return d.toISOString()
    }
  }
  return toIso(v)
}

function guessMimeFromUrl(url: string): string {
  const lower = url.toLowerCase().split('?')[0]
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.pptx') || lower.endsWith('.ppt')) return 'application/vnd.ms-powerpoint'
  if (lower.endsWith('.docx') || lower.endsWith('.doc')) return 'application/msword'
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) return 'application/vnd.ms-excel'
  if (lower.endsWith('.zip') || lower.endsWith('.rar') || lower.endsWith('.7z')) return 'application/zip'
  if (/\.(py|cpp|c|h|js|ts|java|ipynb|txt|md)$/.test(lower)) return 'text/plain'
  if (/\.(png|jpg|jpeg|gif|webp|svg)$/.test(lower)) return 'image/png'
  return 'application/octet-stream'
}

function buildSafeFileName(title: string, url: string, mimeType?: string): string {
  const urlFile = decodeURIComponent((url.split('?')[0].split('/').pop() || '').trim())
  const urlExtMatch = urlFile.match(/(\.[a-zA-Z0-9]{1,8})$/)
  const urlExt = urlExtMatch ? urlExtMatch[1] : ''

  let base = title.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || urlFile || 'resource'
  if (urlExt && !base.toLowerCase().endsWith(urlExt.toLowerCase())) {
    base += urlExt
  } else if (!/\.[a-zA-Z0-9]{1,8}$/.test(base) && mimeType?.includes('pdf')) {
    base += '.pdf'
  }
  return base
}
