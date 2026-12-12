import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core'
import { extractProseDeadlines, formatRichContent } from '@shared/proseDeadlines'
import { parseResilientGradebookHtml } from '@shared/resilientParsers'
import {
  addDaysYmd,
  classifyTermRole,
  formatLocalYmd,
  isBogusCourseId,
  parseZambeelBundle,
  type ZambeelParsedBundle
} from '@shared/zambeelParser'
import { classifyLumsEmail, detectReferenceItem } from '@shared/inboxClassifier'
import {
  assessmentSeqOffsetMs,
  enrichGradesWithStats,
  parseGradebookStatsAjax,
  type ParsedGradebookChartStats
} from '@shared/gradeStats'
import { APP_VERSION, parseGitHubReleaseJson, RELEASES_API_URL, RELEASES_PAGE_URL, type UpdateInfo } from '@shared/updater'
import type {
  Announcement,
  AppState,
  CalendarEvent,
  ClassSession,
  Course,
  CourseResource,
  DeadlineItem,
  Email,
  Grade,
  GradeStatOverride,
  HubApi,
  InboxLink,
  InboxReply,
  ItemType,
  NewTodo,
  PiazzaPost,
  ProseReviewPatch,
  Settings,
  SlackMessage,
  SourceData,
  SourceId,
  SourceStatus
} from '@shared/types'

interface RawSlackMsg {
  teamId: string
  workspace: string
  userId: string
  channelId: string
  channelName: string
  isIm: boolean
  author: string
  text: string
  ts: string
  replyCount: number
}

interface RawSlackReply {
  author: string
  text: string
  ts: string
}

interface WebSessionPlugin {
  connectZambeel(): Promise<{ ok: boolean; text?: string }>
  syncZambeel(opts?: { username?: string; password?: string }): Promise<{ ok: boolean; expired?: boolean; text?: string }>
  connectPiazza(): Promise<{ ok: boolean; cancelled?: boolean; sessionId?: string }>
  getPiazzaCookie(): Promise<{ sessionId: string; cookie: string }>
  connectOutlook(): Promise<{
    ok: boolean
    cancelled?: boolean
    accountName?: string
    domMessages?: { id: string; aria: string; text: string }[]
  }>
  syncOutlook(): Promise<{
    ok: boolean
    expired?: boolean
    accountName?: string
    domMessages?: { id: string; aria: string; text: string }[]
  }>
  fetchOutlookEmail(opts: {
    convId?: string
    subject: string
    sender?: string
  }): Promise<{ ok: boolean; text?: string; links?: { label: string; url: string }[] }>
  setSlackCookie(opts: { dCookie: string }): Promise<{ ok: boolean }>
  getSlackCookie(): Promise<{ dCookie: string; cookieHeader: string }>
  connectSlack(opts?: {
    mode?: 'email' | 'workspace'
  }): Promise<{
    ok: boolean
    cancelled?: boolean
    account?: string
    dCookie?: string
    teams?: SlackTeamCred[]
    messages?: RawSlackMsg[]
  }>
  syncSlack(opts?: {
    dCookie?: string
    teamsJson?: string
  }): Promise<{
    ok: boolean
    expired?: boolean
    account?: string
    dCookie?: string
    teams?: SlackTeamCred[]
    messages?: RawSlackMsg[]
  }>
  fetchSlackThread(opts: {
    token: string
    channelId: string
    ts: string
  }): Promise<{ ok: boolean; replies?: RawSlackReply[] }>
  checkUsbImport(): Promise<{ found: boolean; payload?: string }>
  consumeBgSyncSnapshot(): Promise<{ found: boolean; payload?: string }>
  setBackgroundMode(opts: {
    enabled: boolean
    intervalMin?: number
    lmsUser?: string
    lmsPass?: string
    notifyHours?: string
    promptPermissions?: boolean
  }): Promise<{ ok: boolean }>
  setSystemBarTheme(opts: { topColor: string; bottomColor: string; isDark: boolean }): Promise<{ ok: boolean }>
  installApkUpdate(opts: { url: string }): Promise<{ ok: boolean; message?: string }>
  disconnectWeb(opts: { service: string }): Promise<{ ok: boolean }>
}

const WebSession = registerPlugin<WebSessionPlugin>('WebSession')

interface SlackTeamCred {
  id: string
  name: string
  domain?: string
  token: string
  userId?: string
}

const STATE_KEY = 'lums_hub_android_state_v1'
const CREDS_KEY = 'lums_hub_android_creds_v1'
const LMS_ORIGIN = 'https://lms.lums.edu.pk'
const PIAZZA_API = 'https://piazza.com/logic/api'

const COURSE_COLORS = ['#4f7290', '#b8862b', '#5a8a5e', '#b5654a', '#8a5a7a', '#5f8a8b', '#9a6b3f', '#6b6f9a', '#7a8a4f']

interface StoredCreds {
  lmsUser?: string
  lmsPass?: string
  zambeelUser?: string
  zambeelPass?: string
  zambeelWebConnected?: boolean
  piazzaEmail?: string
  piazzaPass?: string
  piazzaSessionId?: string
  outlookConnected?: boolean
  slackConnected?: boolean
  slackDCookie?: string
  slackTeams?: SlackTeamCred[]
}

interface AndroidPersisted {
  settings: Settings
  user: AppState['user']
  bySource: Partial<Record<SourceId, SourceData>>
  meta: Partial<Record<SourceId, { connected?: boolean; account?: string; lastSync?: string; lastError?: string; log?: string[] }>>
}

function emptySource(): SourceData {
  return {
    courses: [],
    items: [],
    grades: [],
    sessions: [],
    announcements: [],
    emails: [],
    slack: [],
    piazza: [],
    events: [],
    resources: []
  }
}

function defaultPersisted(): AndroidPersisted {
  return {
    settings: {
      userName: '',
      theme: 'light',
      syncIntervalMin: 15,
      notifyHoursBefore: [24, 3],
      notificationsEnabled: true,
      minimizeToTray: false,
      mobileAutoSyncOnOpen: true,
      mobileBackgroundSync: true,
      pinnedSocieties: []
    },
    user: { done: {}, read: {}, notified: {}, dismissedProse: {}, confirmedProse: {}, gradeStats: {} },
    bySource: {},
    meta: {}
  }
}

function loadPersisted(): AndroidPersisted {
  try {
    const raw = localStorage.getItem(STATE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AndroidPersisted> & { bgDefaultV2?: boolean }
      const base = defaultPersisted()
      const mergedSettings = { ...base.settings, ...(parsed.settings ?? {}) }
      if (!parsed.bgDefaultV2) {
        mergedSettings.mobileBackgroundSync = true
        try {
          localStorage.setItem(STATE_KEY, JSON.stringify({ ...parsed, settings: mergedSettings, bgDefaultV2: true }))
        } catch {
          /* ignore */
        }
      }
      return {
        settings: mergedSettings,
        user: { ...base.user, ...(parsed.user ?? {}) },
        bySource: parsed.bySource ?? {},
        meta: parsed.meta ?? {}
      }
    }
  } catch {
    /* ignore */
  }
  return defaultPersisted()
}

function savePersisted(p: AndroidPersisted): void {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({ ...p, bgDefaultV2: true }))
  } catch {
    /* ignore */
  }
}

function loadCreds(): StoredCreds {
  try {
    const raw = localStorage.getItem(CREDS_KEY)
    return raw ? (JSON.parse(raw) as StoredCreds) : {}
  } catch {
    return {}
  }
}

function saveCreds(c: StoredCreds): void {
  try {
    localStorage.setItem(CREDS_KEY, JSON.stringify(c))
  } catch {
    /* ignore */
  }
}

function stripHtml(html?: string | null): string {
  if (!html) return ''
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function shortHash(s: string): string {
  let h = 5381
  for (const ch of s) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0
  return h.toString(36)
}

function colorFor(key: string): string {
  let h = 0
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COURSE_COLORS[h % COURSE_COLORS.length]
}

function parseCourseCodeObj(text: string): { code: string; key: string } | null {
  const m = text.toUpperCase().match(/\b([A-Z]{2,5})\s*[-_– ]?\s*(\d{3,4}[A-Z]?)\b/)
  if (!m) return null
  if (/^(FALL|SPRG|SUMM|WINT|YEAR|TERM|SECT|ROOM|WEEK|PART|PAGE|HTTP)$/.test(m[1])) return null
  return { code: `${m[1]} ${m[2]}`, key: `${m[1]}${m[2]}` }
}

function normalizeCourseId(code: string): string {
  return `course:${code.replace(/\s+/g, '').toUpperCase()}`
}

function cleanInstructor(raw?: string | null): string | undefined {
  if (!raw) return undefined
  const s = raw
    .trim()
    .replace(/^[a-z0-9._-]+(?:@[a-z0-9.-]+)?\s+(?=[A-Z])/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return s || undefined
}

function makeCoursePhone(title: string, fallbackId: string, source: Course['source'], extra: Partial<Course> = {}): Course {
  const code = parseCourseCodeObj(title)
  let name = title
  if (code) {
    name = title
      .replace(
        /\(\s*(?:[A-Za-z]{2,5}\s*[-_ ]?\s*\d{3,4}[A-Za-z]?\s*)?(?:[SLR]\d+\s*[-–]\s*[^)]*|lecture|laboratory|lab|recitation|tutorial|section[^)]*)\)/gi,
        ''
      )
      .replace(/^\s*\d{4}\s+(?:SSE|SHSS|SDSB|MGSHSS|SAHSOL|SOE)\s+/i, '')
      .replace(/\b[A-Za-z]{2,5}\s*[-_ ]?\s*\d{3,4}[A-Za-z]?\b/, '')
      .replace(/\((spring|fall|summer|winter)[^)]*\)/gi, '')
      .replace(/\b(spring|fall|summer|winter)\s*\d{2,4}\b/gi, '')
      .replace(/\(\s*\)/g, '')
      .replace(/\bProblem Sol\b/i, 'Problem Solving')
      .replace(/^[\s\-–:|,.]+|[\s\-–:|,.]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
  }
  const id = code ? `course:${code.key}` : `course:${fallbackId}`
  return {
    id,
    code: code?.code ?? title.slice(0, 14).trim(),
    name: name || title.trim(),
    color: colorFor(code?.key ?? fallbackId),
    source,
    ...extra,
    instructor: cleanInstructor(extra.instructor)
  }
}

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

function guessType(title: string): ItemType {
  const t = title.toLowerCase()
  if (/\b(mid\s*-?term|final|exam|test)\b/.test(t)) return 'exam'
  if (/\bquiz\b/.test(t)) return 'quiz'
  if (/\blab\b/.test(t)) return 'lab'
  if (/\b(project|proposal|presentation|report)\b/.test(t)) return 'project'
  return 'assignment'
}

function toIso(val: unknown): string | null {
  if (val == null || val === '') return null
  if (typeof val === 'number') {
    if (!isFinite(val) || val <= 0) return null
    return new Date(val > 1e12 ? val : val * 1000).toISOString()
  }
  if (typeof val === 'string') {
    const n = Number(val)
    if (!Number.isNaN(n) && val.trim() !== '') return toIso(n)
    const d = new Date(val)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  if (typeof val === 'object') {
    const o = val as Record<string, unknown>
    const cand = [o.time, o.epochMilli, o.millis, o.epochSecond].find((x) => x != null && x !== '' && Number(x) > 0)
    return cand !== undefined ? toIso(cand) : null
  }
  return null
}

function parseSakaiContentDate(v: unknown): string | undefined {
  if (!v) return undefined
  if (typeof v === 'string') {
    const m = v.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/)
    if (m) {
      const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`)
      if (!Number.isNaN(d.getTime())) return d.toISOString()
    }
  }
  return toIso(v) ?? undefined
}

function extractResourceFolder(container: string, url: string, siteId: string, sitePrefix: string): string {
  let rawPath = container
  if (!rawPath && url) {
    const idx = url.indexOf(`/group/${siteId}/`)
    if (idx >= 0) {
      const after = url.slice(idx + `/group/${siteId}/`.length)
      const parts = after.split('/')
      parts.pop()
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

export const isAndroidMobileRuntime = (): boolean =>
  typeof window !== 'undefined' && !!(window as any).__LUMS_HUB_ANDROID__

export const isIosMobileRuntime = (): boolean =>
  typeof window !== 'undefined' && Capacitor.getPlatform() === 'ios'

export function syncAndroidSystemBars(topColor: string, bottomColor: string, isDark: boolean): void {
  if (!isAndroidMobileRuntime()) return
  WebSession.setSystemBarTheme({ topColor, bottomColor, isDark }).catch(() => undefined)
}

export async function loginPiazzaBrowserOnAndroid(): Promise<void> {
  const fn = (window as any).__lumsHubAndroidPiazzaBrowser as (() => Promise<void>) | undefined
  if (fn) await fn()
}

export async function loginSlackOnAndroid(mode: 'email' | 'workspace'): Promise<{ ok: boolean; cancelled?: boolean }> {
  const fn = (window as any).__lumsHubAndroidSlackLogin as
    | ((m: 'email' | 'workspace') => Promise<{ ok: boolean; cancelled?: boolean }>)
    | undefined
  return fn ? await fn(mode) : { ok: false }
}

export async function loginSlackWithCookieOnAndroid(dCookie: string): Promise<void> {
  const fn = (window as any).__lumsHubAndroidSlackCookie as ((c: string) => Promise<void>) | undefined
  if (fn) await fn(dCookie)
}

export function initAndroidHubIfNeeded(): void {
  if (typeof window === 'undefined' || window.hub) return
  ;(window as any).__LUMS_HUB_ANDROID__ = true

  let persisted = loadPersisted()
  const listeners = new Set<(s: AppState) => void>()
  let syncingPromise: Promise<AppState> | null = null

  const buildState = (): AppState => {
    const merged = emptySource()
    const courseMap = new Map<string, Course>()

    for (const src of Object.values(persisted.bySource)) {
      if (!src) continue
      for (const c of src.courses) {
        if (isBogusCourseId(c.id)) continue
        const cleanSec = c.section && /^([SLRT]\d{1,2}|0?\d{1,2})$/i.test(c.section) ? c.section : undefined
        const prev = courseMap.get(c.id)
        if (!prev) {
          courseMap.set(c.id, { ...c, section: cleanSec })
        } else if (c.source === 'lms') {
          courseMap.set(c.id, {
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
      if (src.zambeelSummary) {
        merged.zambeelSummary = { ...(merged.zambeelSummary ?? {}), ...src.zambeelSummary }
      }
      merged.items.push(...src.items)
      merged.grades.push(...src.grades)
      merged.sessions.push(...src.sessions)
      merged.announcements.push(...src.announcements)
      merged.emails.push(...src.emails)
      merged.slack.push(...src.slack)
      merged.piazza.push(...src.piazza)
      merged.events.push(...src.events)
      merged.resources.push(...src.resources)
    }
    const futureCutoffYmd = addDaysYmd(formatLocalYmd(new Date()), 10)
    merged.courses = Array.from(courseMap.values()).map((c) => {
      if (c.source === 'lms') return { ...c, isFutureTerm: false }
      const cSessions = merged.sessions.filter((ss) => ss.courseId === c.id && ss.startDate)
      if (cSessions.length > 0) {
        return { ...c, isFutureTerm: cSessions.every((ss) => ss.startDate! > futureCutoffYmd) }
      }
      if (c.term) {
        return { ...c, isFutureTerm: classifyTermRole(c.term) === 'future' }
      }
      return c
    })
    const proseItems = extractProseDeadlines(merged)
    const dismissed = persisted.user.dismissedProse ?? {}
    const confirmed = persisted.user.confirmedProse ?? {}
    for (const p of proseItems) {
      if (dismissed[p.id]) continue
      const patch = confirmed[p.id]
      merged.items.push({
        ...p,
        ...(patch?.title ? { title: patch.title } : {}),
        ...(patch?.due ? { due: patch.due } : {})
      })
    }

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
          if (persisted.user.done[loser.id] && !persisted.user.done[winner.id]) {
            persisted.user.done[winner.id] = persisted.user.done[loser.id]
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
      const cls = classifyLumsEmail(em, merged.courses, persisted.settings.pinnedSocieties ?? [])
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
      persisted.user.gradeStats
    )

    const defs: { id: SourceId; label: string; canConnect: boolean }[] = [
      { id: 'lms', label: 'LUMS LMS', canConnect: true },
      { id: 'piazza', label: 'Piazza', canConnect: true },
      { id: 'outlook', label: 'Outlook', canConnect: true },
      { id: 'slack', label: 'Slack', canConnect: true },
      { id: 'zambeel', label: 'Zambeel', canConnect: true }
    ]

    const sources: SourceStatus[] = defs.map((d) => {
      const m = persisted.meta[d.id]
      return {
        id: d.id,
        label: d.label,
        connected: !!m?.connected,
        canConnect: d.canConnect,
        account: m?.account,
        lastSync: m?.lastSync,
        lastError: m?.lastError,
        log: m?.log
      }
    })

    return {
      ...merged,
      settings: persisted.settings,
      user: persisted.user,
      sources
    }
  }

  const emit = (): AppState => {
    savePersisted(persisted)
    const st = buildState()
    listeners.forEach((cb) => cb(st))
    return st
  }

  // Check if the laptop pushed a USB setup/data bundle via `adb`
  const checkAndApplyUsbImport = async (): Promise<boolean> => {
    try {
      const res = await WebSession.checkUsbImport()
      if (!res?.found || !res.payload) return false
      const bundle = JSON.parse(res.payload)
      if (bundle.data && typeof bundle.data === 'object') {
        const cleanData = { ...bundle.data }
        delete cleanData.sample
        persisted.bySource = { ...persisted.bySource, ...cleanData }
      }
      if (bundle.meta && typeof bundle.meta === 'object') {
        persisted.meta = { ...persisted.meta, ...bundle.meta }
      }
      if (bundle.user && typeof bundle.user === 'object') {
        persisted.user = {
          done: { ...persisted.user.done, ...(bundle.user.done ?? {}) },
          read: { ...persisted.user.read, ...(bundle.user.read ?? {}) },
          notified: { ...persisted.user.notified, ...(bundle.user.notified ?? {}) },
          dismissedProse: { ...(persisted.user.dismissedProse ?? {}), ...(bundle.user.dismissedProse ?? {}) },
          confirmedProse: { ...(persisted.user.confirmedProse ?? {}), ...(bundle.user.confirmedProse ?? {}) },
          gradeStats: { ...(persisted.user.gradeStats ?? {}), ...(bundle.user.gradeStats ?? {}) }
        }
      }
      if (bundle.userName && !persisted.settings.userName) {
        persisted.settings.userName = String(bundle.userName)
      }
      if (bundle.creds && typeof bundle.creds === 'object') {
        const cur = loadCreds()
        const mergedCreds: StoredCreds = { ...cur, ...bundle.creds }
        saveCreds(mergedCreds)
        if (mergedCreds.slackDCookie) {
          await WebSession.setSlackCookie({ dCookie: mergedCreds.slackDCookie }).catch(() => undefined)
        }
      }
      syncNativeBgSchedule()
      emit()
      return true
    } catch {
      return false
    }
  }

  const extractLinksPhone = (raw: string): InboxLink[] => {
    const seen = new Set<string>()
    const out: InboxLink[] = []
    const add = (url: string, label?: string) => {
      let clean = url.replace(/&amp;/g, '&').replace(/[),.;:]+$/, '').trim()
      try {
        const u = new URL(clean)
        if (u.hostname.includes('safelinks.protection.outlook.com')) {
          const inner = u.searchParams.get('url')
          if (inner && /^https?:\/\//i.test(inner)) clean = inner
        }
      } catch {
        /* ignore */
      }
      if (!/^https?:\/\//i.test(clean) || seen.has(clean)) return
      seen.add(clean)
      let lbl = (label || '').trim()
      if (!lbl || lbl.length > 70 || /^https?:\/\//i.test(lbl)) {
        try {
          const u = new URL(clean)
          lbl = u.hostname.replace(/^www\./, '') + (u.pathname && u.pathname !== '/' ? u.pathname.slice(0, 26) : '')
        } catch {
          lbl = clean.slice(0, 44)
        }
      }
      out.push({ label: lbl, url: clean })
    }
    const aRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
    let m: RegExpExecArray | null
    while ((m = aRe.exec(raw)) !== null) add(m[1], stripHtml(m[2]))
    const re = /<(https?:\/\/[^>|]+)(?:\|([^>]+))?>/g
    while ((m = re.exec(raw)) !== null) add(m[1], m[2])
    const bare = /https?:\/\/[^\s<>"'`]+/gi
    while ((m = bare.exec(raw)) !== null) add(m[0])
    return out.slice(0, 20)
  }

  const cleanSlackTextPhone = (raw: string): string =>
    stripHtml(
      raw
        .replace(/<!(channel|here|everyone)>/gi, '@$1')
        .replace(/<@[A-Z0-9]+(?:\|([^>]+))?>/g, (_m, n) => (n ? `@${n}` : '@user'))
        .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
        .replace(/<(https?:\/\/[^>|]+)\|([^>]+)>/g, '$2 ($1)')
        .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    )

  // ==================== 1. LUMS LMS (WITH FULL GRADEBOOKNG + ASSIGNMENT GRADES!) ====================
  const getJsonLms = async (url: string): Promise<any> => {
    const res = await CapacitorHttp.get({
      url,
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }
    })
    if (res.status === 401 || res.status === 403) throw new Error(`LMS auth error (${res.status})`)
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data
  }

  const getHtmlLms = async (url: string): Promise<string> => {
    const fullUrl = url.startsWith('http') ? url : `${LMS_ORIGIN}${url}`
    const res = await CapacitorHttp.get({
      url: fullUrl,
      responseType: 'text',
      headers: { Accept: 'text/html,application/xhtml+xml,*/*', 'Cache-Control': 'no-cache' }
    })
    return typeof res.data === 'string' ? res.data : String(res.data ?? '')
  }

  const checkLmsSession = async (): Promise<{ eid: string; displayName: string } | null> => {
    try {
      const u = await getJsonLms(`${LMS_ORIGIN}/direct/user/current.json`)
      const id = u?.eid || u?.id
      if (id && id !== 'anonymous') {
        return { eid: String(u.eid || id), displayName: String(u.displayName || u.eid || id) }
      }
    } catch {
      /* try session endpoint */
    }
    try {
      const s = await getJsonLms(`${LMS_ORIGIN}/direct/session/current.json`)
      const id = s?.userEid || s?.userId
      if (id && id !== 'anonymous') {
        return { eid: String(s.userEid || id), displayName: String(s.userDisplayName || s.userEid || id) }
      }
    } catch {
      /* not signed in */
    }
    return null
  }

  const syncLmsOnPhone = async (forceLogin = false): Promise<void> => {
    const creds = loadCreds()
    const lmsUser = (creds.lmsUser || creds.zambeelUser || '').replace(/@.*$/, '').trim()
    const lmsPass = creds.lmsPass || creds.zambeelPass || ''
    if (!lmsUser || !lmsPass) return
    const log: string[] = []
    const prevLms = persisted.bySource.lms ?? emptySource()

    try {
      let who = forceLogin ? null : await checkLmsSession()
      if (!who) {
        try {
          await CapacitorHttp.get({ url: `${LMS_ORIGIN}/portal/login` })
        } catch {
          if (!forceLogin) return // Offline — keep cached LMS data without setting an auth error!
          throw new Error('Network unreachable — check your internet connection.')
        }
        const reloginBody = `eid=${encodeURIComponent(lmsUser)}&pw=${encodeURIComponent(lmsPass)}&submit=Log+in`
        await CapacitorHttp.post({
          url: `${LMS_ORIGIN}/portal/relogin`,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          data: reloginBody
        }).catch(() => undefined)
        who = await checkLmsSession()

        if (!who) {
          const xloginBody = `eid=${encodeURIComponent(lmsUser)}&pw=${encodeURIComponent(lmsPass)}&submit=Log+In`
          await CapacitorHttp.post({
            url: `${LMS_ORIGIN}/portal/xlogin`,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            data: xloginBody
          }).catch(() => undefined)
          who = await checkLmsSession()
        }
      }

      if (!who) {
        throw new Error('Invalid LUMS ID or password.')
      }

      const cleanUserName = who.displayName.replace(/^\s*\d+\s+/, '').trim()
      if (!persisted.settings.userName && cleanUserName) {
        persisted.settings.userName = cleanUserName
      }
      log.push(`Signed in as ${who.eid} (${who.displayName})`)

      // 1) Discover all course sites (including Lecture + Lab + Recitation)
      const siteJson = await getJsonLms(`${LMS_ORIGIN}/direct/site.json?_limit=200`)
      const allSites: any[] = siteJson?.site_collection ?? []
      const siteToCourse = new Map<string, Course>()
      const siteRawTitle = new Map<string, string>()

      const candidates: { siteId: string; rawTitle: string; course: Course; isCourse: boolean }[] = []
      for (const s of allSites) {
        const siteId = String(s.id ?? s.entityId ?? '')
        const title = String(s.title ?? s.entityTitle ?? '')
        if (!siteId || siteId.startsWith('~') || siteId === '!error' || siteId === '!gateway' || !title) continue
        if (/^(my workspace|home|help|administration)$/i.test(title.trim())) continue
        const isCourse =
          String(s.type ?? '').toLowerCase().includes('course') ||
          !!parseCourseCodeObj(title) ||
          !!(s.props && (s.props.term || s.props.term_eid))
        const course = makeCoursePhone(title, `site-${siteId}`, 'lms', {
          url: `${LMS_ORIGIN}/portal/site/${siteId}`,
          instructor: s.contactName || s.siteOwner?.userDisplayName || undefined
        })
        candidates.push({ siteId, rawTitle: title, course, isCourse })
      }

      const chosen = candidates.some((c) => c.isCourse) ? candidates.filter((c) => c.isCourse) : candidates
      for (const c of chosen) {
        siteToCourse.set(c.siteId, c.course)
        siteRawTitle.set(c.siteId, c.rawTitle)
      }

      const out = emptySource()
      out.courses = dedupeCourses(
        [...siteToCourse.entries()].map(([siteId, course]) => ({
          course,
          rawTitle: siteRawTitle.get(siteId) ?? ''
        }))
      )

      const ensureCourseForSite = (siteId?: string, siteTitle?: string): string | undefined => {
        if (!siteId || siteId.startsWith('~') || siteId.startsWith('!')) return undefined
        const existing = siteToCourse.get(siteId)
        if (existing) return existing.id
        if (siteTitle) {
          const c = makeCoursePhone(siteTitle, `site-${siteId}`, 'lms', { url: `${LMS_ORIGIN}/portal/site/${siteId}` })
          siteToCourse.set(siteId, c)
          siteRawTitle.set(siteId, siteTitle)
          if (!out.courses.some((x) => x.id === c.id)) out.courses.push(c)
          return c.id
        }
        return undefined
      }

      const firstSeenGrade = (
        id: string,
        fallbackIso?: string | null,
        courseId?: string,
        title?: string
      ): string => {
        const existing = prevLms.grades.find((g) => g.id === id)
        if (existing?.releasedAt) return existing.releasedAt
        if (fallbackIso) return fallbackIso
        const courseHadPriorGrades = courseId
          ? prevLms.grades.some((g) => g.courseId === courseId)
          : prevLms.grades.length > 0
        if (courseHadPriorGrades) return new Date().toISOString()
        const baseMs = Date.now() - 12 * 86400_000 + (title ? assessmentSeqOffsetMs(title) : 0)
        return new Date(Math.min(Date.now() - 60_000, baseMs)).toISOString()
      }

      // 2) Discover tool URLs per site (GradebookNG, Assignments, Samigo, Resources) in parallel
      const siteTools = new Map<string, Map<string, string>>()
      const siteDirectTools = new Map<string, Map<string, string>>()
      await Promise.allSettled(
        [...siteToCourse.keys()].map(async (siteId) => {
          try {
            const pages = await getJsonLms(`${LMS_ORIGIN}/direct/site/${encodeURIComponent(siteId)}/pages.json`)
            const toolsMap = new Map<string, string>()
            const directMap = new Map<string, string>()
            if (Array.isArray(pages)) {
              for (const p of pages) {
                for (const t of p.tools ?? []) {
                  if (t?.toolId && t?.url) {
                    const u = String(t.url)
                    toolsMap.set(String(t.toolId), u.startsWith('http') ? u : `${LMS_ORIGIN}${u}`)
                  }
                  if (t?.toolId && t?.id) {
                    directMap.set(String(t.toolId), `${LMS_ORIGIN}/portal/site/${siteId}/tool/${String(t.id)}/`)
                  }
                }
              }
            }
            siteTools.set(siteId, toolsMap)
            siteDirectTools.set(siteId, directMap)
          } catch {
            /* ignore */
          }
        })
      )

      const siteUrl = (siteId?: string) => (siteId ? `${LMS_ORIGIN}/portal/site/${siteId}` : `${LMS_ORIGIN}/portal`)
      const toolUrl = (siteId: string | undefined, toolId: string) =>
        (siteId ? siteTools.get(siteId)?.get(toolId) : undefined) ?? siteUrl(siteId)

      const normTitle = (s: string) =>
        s
          .replace(/^\s*due\s*:?\s*/i, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '')

      const hasItem = (courseId: string | undefined, title: string) => {
        const nt = normTitle(title)
        return out.items.some((i) => i.courseId === courseId && normTitle(i.title) === nt)
      }

      // 3) Assignments + Graded Submissions (`/direct/assignment/my.json` + per-site)
      const seenAssignmentIds = new Set<string>()
      const isSubSubmitted = (s: any, topStatus?: unknown): boolean => {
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

      const ingestAssignments = (list: any[], fallbackSiteId?: string) => {
        for (const a of list) {
          const rawId = String(a.id ?? a.entityId ?? '')
          if (!rawId || seenAssignmentIds.has(rawId)) continue
          seenAssignmentIds.add(rawId)
          const due = toIso(a.dueTime ?? a.dueDate ?? a.dueTimeString ?? a.closeTime)
          if (!due) continue
          const siteId: string | undefined = a.context ?? a.siteId ?? fallbackSiteId
          const courseId = ensureCourseForSite(siteId, a.contextName ?? a.siteTitle)
          const subs: any[] = Array.isArray(a.submissions) ? a.submissions : []
          const mine = subs[0]
          const grade = mine?.grade ?? mine?.gradeDisplay
          const isGraded = !!(
            mine &&
            (mine.graded || mine.returned) &&
            grade != null &&
            String(grade).trim() !== '' &&
            /\d/.test(String(grade))
          )
          const submitted = isGraded || subs.some((s) => isSubSubmitted(s, a.status)) || isSubSubmitted(undefined, a.status)
          let title = String(a.title ?? 'Assignment').trim()
          const rawSite = siteId ? (siteRawTitle.get(siteId) ?? '') : ''
          const secTag = /\brecitation\b/i.test(rawSite) ? 'Recitation' : /\b(lab|laboratory)\b/i.test(rawSite) ? 'Lab' : ''
          if (secTag && hasItem(courseId, title) && !new RegExp(`\\b${secTag}\\b`, 'i').test(title)) {
            title = `${secTag} · ${title}`
          }
          const richAssign = formatRichContent(a.instructions, a.attachments, LMS_ORIGIN)
          out.items.push({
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
          })

          const max = Number(a.gradeScaleMaxPoints ?? a.maxGradePoint ?? a.maxPoints)
          if (isGraded && courseId) {
            const score = Number(String(grade).replace(/[^\d.]/g, ''))
            const returnedIso =
              toIso(mine?.dateReturned ?? mine?.dateReturnedEpochSeconds ?? mine?.timeLastModified ?? a.timeLastModified) ??
              (Date.parse(due) <= Date.now() ? due : null)
            out.grades.push({
              id: `lms-ga-${rawId}`,
              courseId,
              title,
              score: Number.isNaN(score) ? null : score,
              max: max > 0 ? max : 100,
              releasedAt: firstSeenGrade(`lms-ga-${rawId}`, returnedIso, courseId, title),
              source: 'lms',
              url: toolUrl(siteId, 'sakai.assignment.grades')
            })
          }
        }
      }

      try {
        const myAssign = await getJsonLms(`${LMS_ORIGIN}/direct/assignment/my.json`)
        ingestAssignments(myAssign?.assignment_collection ?? [])
      } catch {
        /* fallback to per-site */
      }

      // 4) Announcements (user synoptic feed + per-site so every subject syncs all announcements)
      const seenAnnIds = new Set<string>()
      const ingestAnnouncements = (list: any[], fallbackSiteId?: string) => {
        for (const an of list) {
          const sId = String(an.siteId ?? fallbackSiteId ?? '')
          if (!sId || sId.startsWith('!')) continue
          const id = `lms-an-${an.id ?? an.announcementId ?? shortHash(String(an.title) + String(an.createdOn))}`
          if (seenAnnIds.has(id)) continue
          seenAnnIds.add(id)
          const courseId = ensureCourseForSite(sId, an.siteTitle)
          const richAnn = formatRichContent(an.body, an.attachments, LMS_ORIGIN)
          out.announcements.push({
            id,
            courseId,
            title: String(an.title ?? 'Announcement'),
            body: richAnn.text.slice(0, 12_000),
            links: richAnn.links.length > 0 ? richAnn.links : undefined,
            author: an.createdByDisplayName || undefined,
            postedAt: toIso(an.createdOn) ?? new Date().toISOString(),
            source: 'lms',
            url: toolUrl(sId, 'sakai.announcements')
          })
        }
      }
      try {
        const anRes = await getJsonLms(`${LMS_ORIGIN}/direct/announcement/user.json?n=100&d=90`)
        ingestAnnouncements(anRes?.announcement_collection ?? [])
      } catch {
        /* fallback per-site below */
      }
      await Promise.allSettled(
        [...siteToCourse.keys()].map(async (siteId) => {
          try {
            const siteAn = await getJsonLms(`${LMS_ORIGIN}/direct/announcement/site/${encodeURIComponent(siteId)}.json?n=30`)
            ingestAnnouncements(siteAn?.announcement_collection ?? [], siteId)
          } catch {
            /* skip */
          }
        })
      )

      const prevGradeById = new Map(prevLms.grades.map((g) => [g.id, g]))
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

      // 5) Per-site (parallel across all courses!): Assignments, Samigo Quizzes, GradebookNG HTML, Resources, Calendar
      await Promise.allSettled(
        Array.from(siteToCourse.entries()).map(async ([siteId, course]) => {
        // 5a) Per-site assignments
        try {
          const aJson = await getJsonLms(`${LMS_ORIGIN}/direct/assignment/site/${encodeURIComponent(siteId)}.json`)
          ingestAssignments(aJson?.assignment_collection ?? [], siteId)
        } catch {
          /* skip */
        }

        // 5b) Tests & Quizzes (Samigo)
        try {
          const samRes = await getJsonLms(`${LMS_ORIGIN}/direct/sam_pub/context/${encodeURIComponent(siteId)}.json`)
          const samUrl = siteTools.get(siteId)?.get('sakai.samigo')
          for (const q of samRes?.sam_pub_collection ?? []) {
            const title = String(q.title ?? 'Quiz').trim()
            const due = toIso(q.dueDate ?? q.lateHandlingDate ?? q.retractDate)
            if (!due || hasItem(course.id, title)) continue
            const pubId = q.publishedAssessmentId ?? q.id ?? shortHash(siteId + title)
            const richQuiz = formatRichContent(q.description ?? q.comments, q.attachments, LMS_ORIGIN)
            out.items.push({
              id: `lms-sam-${siteId}-${pubId}`,
              courseId: course.id,
              title,
              type: guessType(title),
              due,
              source: 'lms',
              url: samUrl ?? siteUrl(siteId),
              description: richQuiz.text || undefined,
              links: richQuiz.links.length > 0 ? richQuiz.links : undefined
            })
          }
        } catch {
          /* skip */
        }

        // 5c) Gradebook HTML (3-layer resilient parser: GradebookNG #gradeSummaryTable -> Generic header table -> REST)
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
            const fetchGb = async (u: string) => {
              const full = u.startsWith('http') ? u : `${LMS_ORIGIN}${u}`
              const r = await CapacitorHttp.get({
                url: full,
                responseType: 'text',
                headers: { Accept: 'text/html,application/xhtml+xml,*/*', 'Cache-Control': 'no-cache' }
              })
              return {
                url: r.url || full,
                html: typeof r.data === 'string' ? r.data : String(r.data ?? '')
              }
            }

            let resGb = await fetchGb(directGbToolUrl ?? gbUrl!)
            let activeGbUrl = resGb.url
            let html = resGb.html
            let parsed = parseResilientGradebookHtml(html, activeGbUrl)
            if (!parsed.some((c) => c.rows.length > 0) && gbUrl && (directGbToolUrl ?? gbUrl) !== gbUrl) {
              resGb = await fetchGb(gbUrl)
              activeGbUrl = resGb.url
              html = resGb.html
              parsed = parseResilientGradebookHtml(html, activeGbUrl)
            }
            if (!parsed.some((c) => c.rows.length > 0)) {
              const iframeMatch = html.match(/<iframe[^>]+src=["']([^"']*tool[^"']+)["']/i)
              if (iframeMatch?.[1]) {
                resGb = await fetchGb(new URL(iframeMatch[1], activeGbUrl).toString())
                activeGbUrl = resGb.url
                html = resGb.html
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
                      releasedAt: firstSeenGrade(id, null, course.id, title),
                      source: 'lms',
                      url: gbUrl
                    }
                    out.grades.push(g)
                    seenGrade.set(key, g)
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
                    releasedAt: firstSeenGrade(
                      id,
                      row.dueMs > 0 && row.dueMs < Date.now() ? toIso(row.dueMs) : null,
                      course.id,
                      row.title
                    ),
                    source: 'lms',
                    url: gbUrl
                  }
                  out.grades.push(g)
                  seenGrade.set(key, g)
                  maybeQueueStats(g, row.statsAjaxUrl, row.wicketBaseUrl)
                }
              }

              // Sequentially query Wicket AJAX statistics links on this Gradebook page via native CapacitorHttp
              for (const q of pendingStatsQueue) {
                try {
                  const baseHdr = q.wicketBaseUrl ?? new URL(activeGbUrl).pathname.replace(/^\//, '')
                  const ajaxRes = await CapacitorHttp.get({
                    url: q.ajaxUrl,
                    responseType: 'text',
                    headers: {
                      'Wicket-Ajax': 'true',
                      'Wicket-Ajax-BaseURL': baseHdr,
                      Accept: 'application/xml, text/xml, */*; q=0.01',
                      'X-Requested-With': 'XMLHttpRequest',
                      'Cache-Control': 'no-cache'
                    }
                  })
                  if (ajaxRes.status >= 200 && ajaxRes.status < 300) {
                    const xmlText = typeof ajaxRes.data === 'string' ? ajaxRes.data : String(ajaxRes.data ?? '')
                    const chartStats = parseGradebookStatsAjax(xmlText, q.grade.score, q.grade.max)
                    if (chartStats) applyChartStats(q.grade, chartStats)
                  }
                } catch {
                  /* keep cached stats if any */
                }
              }
            }
          } catch {
            /* fallback to REST gradebook */
          }
        }

        // 5d) Fallback: `/direct/gradebook/site/{siteId}.json`
        if (!parsedNg) {
          try {
            const gJson = await getJsonLms(`${LMS_ORIGIN}/direct/gradebook/site/${encodeURIComponent(siteId)}.json`)
            const items: any[] = gJson?.assignments ?? gJson?.gradebookItems ?? gJson?.items ?? gJson?.gradebook_collection ?? []
            for (const it of items) {
              const title = String(it.itemName ?? it.name ?? 'Grade').trim()
              const raw = it.grade ?? it.score
              if (raw == null || raw === '') continue
              const score = Number(String(raw).replace(/[^\d.]/g, ''))
              const max = Number(it.pointsPossible ?? it.points_possible ?? it.maxPoints ?? it.points ?? 100)
              const key = `${course.id}|${normTitle(title)}`
              if (seenGrade.has(key)) continue
              const id = `lms-g-${shortHash(siteId + title)}`
              const g: Grade = {
                id,
                courseId: course.id,
                title,
                score: Number.isNaN(score) ? null : score,
                max: max > 0 ? max : 100,
                weight: Number(it.weight) > 0 ? Number(it.weight) * (Number(it.weight) <= 1 ? 100 : 1) : undefined,
                releasedAt: firstSeenGrade(id, toIso(it.dueDate), course.id, title),
                source: 'lms',
                url: siteUrl(siteId)
              }
              out.grades.push(g)
              seenGrade.set(key, g)
            }
          } catch {
            /* skip */
          }
        }

        // 5e) Per-site Calendar
        try {
          const calJson = await getJsonLms(`${LMS_ORIGIN}/direct/calendar/site/${encodeURIComponent(siteId)}.json`)
          for (const e of calJson?.calendar_collection ?? []) {
            const start = toIso(e.firstTime ?? e.start)
            if (!start) continue
            const type = String(e.type ?? '').toLowerCase()
            const rawTitle = String(e.title ?? e.displayName ?? 'Event').trim()
            const isDuePrefix = /^\s*due\s*:?\s+/i.test(rawTitle)
            const title = rawTitle.replace(/^\s*due\s*:?\s+/i, '').trim() || rawTitle
            const id = `lms-cal-${e.eventId ?? shortHash(siteId + title + start)}`
            if (
              isDuePrefix ||
              /exam|quiz|deadline/.test(type) ||
              /\b(quiz|exam|mid\s*-?term|final|lab|assignment|pset|problem\s*set|homework|hw|project|report|essay|proposal|presentation|worksheet|submission|test)\b/i.test(
                title
              )
            ) {
              if (!hasItem(course.id, title)) {
                out.items.push({
                  id,
                  courseId: course.id,
                  title,
                  type: type.includes('exam') ? 'exam' : type.includes('quiz') ? 'quiz' : guessType(title),
                  due: start,
                  source: 'lms',
                  url: siteUrl(siteId),
                  description: stripHtml(e.description).slice(0, 500) || undefined,
                  submitted: seenGrade.has(`${course.id}|${normTitle(title)}`)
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
              })
            }
          }
        } catch {
          /* skip */
        }

        // 5f) Resources
        const rawSiteName = siteRawTitle.get(siteId) ?? ''
        const sitePrefix = /\brecitation\b/i.test(rawSiteName) ? 'Recitation' : /\blab\b/i.test(rawSiteName) ? 'Lab' : ''
        try {
          const rJson = await getJsonLms(`${LMS_ORIGIN}/direct/content/site/${encodeURIComponent(siteId)}.json`)
          for (const r of rJson?.content_collection ?? []) {
            const typeStr = String(r.type ?? '')
            const rawUrl = String(r.url ?? '').trim()
            if (!rawUrl || rawUrl.endsWith('/')) continue
            if (typeStr === 'org.sakaiproject.content.types.folder' || typeStr === 'collection') continue
            if (Number(r.numChildren) > 0 || r.hidden === true || r.visible === false) continue
            const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${LMS_ORIGIN}${rawUrl}`
            const id = `lms-res-${shortHash(fullUrl)}`
            if (out.resources.some((x) => x.id === id)) continue
            out.resources.push({
              id,
              courseId: course.id,
              title: String(r.title ?? '').trim() || decodeURIComponent(fullUrl.split('/').pop() || 'File'),
              folder: extractResourceFolder(String(r.container ?? ''), fullUrl, siteId, sitePrefix),
              url: fullUrl,
              mimeType: typeStr || undefined,
              size: typeof r.size === 'number' && r.size > 0 ? r.size : undefined,
              updatedAt: parseSakaiContentDate(r.modifiedDate ?? r.createdDate ?? r.lastModified),
              source: 'lms'
            })
          }
        } catch {
          /* skip */
        }
        })
      )

      // Feature #4: Detect deadline shifts / extensions (>= 15 min) vs previous LMS snapshot
      const prevItems = persisted.bySource.lms?.items ?? []
      if (prevItems.length > 0 && out.items.length > 0) {
        const prevMap = new Map(prevItems.map((it) => [it.id, it]))
        const nowMs = Date.now()
        for (const it of out.items) {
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

      log.push(`Synced ${out.courses.length} courses, ${out.items.length} deadlines, ${out.grades.length} grades`)
      persisted.bySource.lms = out
      persisted.meta.lms = {
        connected: true,
        account: `${who.eid} ${cleanUserName}`.trim(),
        lastSync: new Date().toISOString(),
        lastError: undefined,
        log
      }
    } catch (err) {
      persisted.meta.lms = {
        ...(persisted.meta.lms ?? {}),
        lastError: err instanceof Error ? err.message : String(err),
        log
      }
      throw err
    }
  }

  // ==================== 2. PIAZZA (WITH CSRF-TOKEN + BROWSER SSO SUPPORT!) ====================
  const piazzaRpcPhone = async (method: string, params: any = {}): Promise<any> => {
    const creds = loadCreds()
    let csrf = creds.piazzaSessionId || ''
    let cookieHeader = ''
    try {
      const ck = await WebSession.getPiazzaCookie()
      if (ck.sessionId) csrf = ck.sessionId
      if (ck.cookie) cookieHeader = ck.cookie
    } catch {
      /* ignore */
    }
    if (!cookieHeader && csrf) cookieHeader = `session_id=${csrf}`

    const aid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const res = await CapacitorHttp.post({
      url: `${PIAZZA_API}?method=${encodeURIComponent(method)}&aid=${aid}`,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(csrf ? { 'CSRF-Token': csrf } : {}),
        ...(cookieHeader ? { Cookie: cookieHeader } : {})
      },
      data: { method, params }
    })

    const setCookie = String(res.headers?.['Set-Cookie'] ?? res.headers?.['set-cookie'] ?? '')
    const sidMatch = setCookie.match(/session_id=([^;\s,]+)/)
    if (sidMatch?.[1]) {
      saveCreds({ ...loadCreds(), piazzaSessionId: sidMatch[1] })
    }

    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data
    if (json?.error) throw new Error(String(json.error))
    return json?.result
  }

  const syncNativeBgSchedule = (promptPermissions = false): void => {
    try {
      const creds = loadCreds()
      const bgUser = (creds.lmsUser || creds.zambeelUser || '').replace(/@.*$/, '').trim()
      const bgPass = creds.lmsPass || creds.zambeelPass || ''
      WebSession.setBackgroundMode({
        enabled: persisted.settings.mobileBackgroundSync !== false,
        intervalMin: persisted.settings.syncIntervalMin ?? 15,
        lmsUser: bgUser,
        lmsPass: bgPass,
        notifyHours: (persisted.settings.notifyHoursBefore ?? [24, 3]).join(','),
        promptPermissions
      }).catch(() => undefined)
    } catch {
      /* never throw */
    }
  }

  const checkAndApplyBgSnapshot = async (): Promise<boolean> => {
    try {
      const res = await WebSession.consumeBgSyncSnapshot()
      if (!res?.found || !res.payload) return false
      const snap = JSON.parse(res.payload)
      const lms = persisted.bySource.lms ?? emptySource()
      let changed = false

      if (Array.isArray(snap.assignments) && snap.assignments.length > 0) {
        const itemMap = new Map(lms.items.map((it) => [it.id, it]))
        const nowMs = Date.now()
        for (const a of snap.assignments) {
          const rawId = String(a.id ?? a.entityId ?? '')
          const due = toIso(a.dueTime ?? a.dueDate ?? a.dueTimeString ?? a.closeTime)
          if (!rawId || !due) continue
          const id = `lms-a-${rawId}`
          const old = itemMap.get(id)
          const title = String(a.title ?? old?.title ?? 'Assignment').trim()
          const matchedCourse = lms.courses.find(
            (c) => a.contextName && String(a.contextName).toUpperCase().replace(/\s+/g, '').includes(c.code.replace(/\s+/g, ''))
          )
          const subs: any[] = Array.isArray(a.submissions) ? a.submissions : []
          const s0 = subs[0]
          const submitted = !!(old?.submitted || (s0 && s0.submitted === true && Number(s0.dateSubmittedEpochSeconds ?? 0) > 0))
          const richBg = a.instructions ? formatRichContent(a.instructions, a.attachments, LMS_ORIGIN) : null
          const nextItem: DeadlineItem = {
            ...(old ?? {
              id,
              courseId: matchedCourse?.id,
              title,
              type: guessType(title),
              source: 'lms' as const,
              url: matchedCourse?.url ?? `${LMS_ORIGIN}/portal`
            }),
            due,
            submitted,
            ...(richBg?.text ? { description: richBg.text } : {}),
            ...(richBg?.links.length ? { links: richBg.links } : {})
          }
          if (old) {
            const oldMs = new Date(old.due).getTime()
            const newMs = new Date(due).getTime()
            if (Number.isFinite(oldMs) && Number.isFinite(newMs) && Math.abs(newMs - oldMs) >= 15 * 60_000) {
              nextItem.previousDue = old.due
              nextItem.dueChangedAt = new Date(nowMs).toISOString()
            }
          }
          itemMap.set(id, nextItem)
          changed = true
        }
        lms.items = [...itemMap.values()]
      }

      if (Array.isArray(snap.announcements) && snap.announcements.length > 0) {
        const annMap = new Map(lms.announcements.map((an) => [an.id, an]))
        for (const an of snap.announcements) {
          const rawAid = String(an.id ?? an.announcementId ?? '')
          if (!rawAid) continue
          const id = `lms-an-${rawAid}`
          if (!annMap.has(id)) {
            const matchedCourse = lms.courses.find(
              (c) => an.siteTitle && String(an.siteTitle).toUpperCase().replace(/\s+/g, '').includes(c.code.replace(/\s+/g, ''))
            )
            annMap.set(id, {
              id,
              courseId: matchedCourse?.id,
              title: String(an.title ?? 'Announcement'),
              body: stripHtml(an.body).slice(0, 4000),
              author: an.createdByDisplayName || undefined,
              postedAt: toIso(an.createdOn) ?? new Date().toISOString(),
              source: 'lms',
              url: matchedCourse?.url ?? `${LMS_ORIGIN}/portal`
            })
            changed = true
          }
        }
        lms.announcements = [...annMap.values()]
      }

      const hasSyncedAt = typeof snap.syncedAt === 'string' && snap.syncedAt.length > 0
      const lmsConnected = !!(persisted.meta.lms?.connected || lms.courses.length > 0)
      if (changed || (hasSyncedAt && lmsConnected)) {
        persisted.bySource.lms = lms
        persisted.meta.lms = {
          ...(persisted.meta.lms ?? { connected: true }),
          lastSync: snap.syncedAt || new Date().toISOString(),
          lastError: undefined
        }
        savePersisted(persisted)
        return true
      }
    } catch {
      /* ignore */
    }
    return false
  }

  let lastOutlookWebSyncAt = 0
  let lastZambeelSyncAt = 0

  const syncPiazzaOnPhone = async (throwOnError = false): Promise<void> => {
    const creds = loadCreds()
    if (!creds.piazzaEmail && !creds.piazzaSessionId) return
    try {
      let user: any = null
      try {
        user = await piazzaRpcPhone('user.status', {})
      } catch {
        user = null
      }
      if ((!user || (!user.id && !user.email && !user.name)) && creds.piazzaEmail && creds.piazzaPass) {
        try {
          await piazzaRpcPhone('user.login', { email: creds.piazzaEmail, pass: creds.piazzaPass })
          user = await piazzaRpcPhone('user.status', {})
        } catch (loginErr) {
          const lMsg = loginErr instanceof Error ? loginErr.message : String(loginErr)
          if (!/invalid|password|email|auth/i.test(lMsg) && !throwOnError) {
            return // Offline — keep cached Piazza posts without setting an auth error
          }
          throw loginErr
        }
      }
      if (!user || (!user.id && !user.email && !user.name)) {
        throw new Error('Piazza sign-in expired. Please sign in again.')
      }

      const networks: any[] = Array.isArray(user.networks) ? user.networks : []
      const activeNets = networks.filter((n) => n && n.id && n.status !== 'inactive')
      const netsToSync = (activeNets.length > 0 ? activeNets : networks).slice(0, 10)
      const knownCourses = buildState().courses
      const prevById = new Map((persisted.bySource.piazza?.piazza ?? []).map((p) => [p.id, p]))
      const out = emptySource()

      await Promise.allSettled(
        netsToSync.map(async (net) => {
          const nid = String(net.id)
          const courseNum = String(net.course_number || net.num || net.name || nid)
          const combinedTitle = `${courseNum} ${net.name || ''}`
          const upperCombined = combinedTitle.toUpperCase()
          const cleanedTokens = combinedTitle
            .replace(/^\s*\d{4}\s+(?:SSE|SHSS|SDSB|MGSHSS|SAHSOL|SOE)\s+/i, ' ')
            .replace(/\b(?:2601|2501|2602|sse|shss|sdsb|mgshss|sahsol|soe|fall|spring|summer|20\d\d|26|27)\b/gi, ' ')
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((w) => w.length >= 4)
          const matched = knownCourses.find((c) => {
            const compact = c.code.replace(/\s+/g, '')
            if (upperCombined.replace(/\s+/g, '').includes(compact)) return true
            const cleanName = c.name.replace(/\([^)]*\)/g, '').trim().toLowerCase()
            if (cleanName.length >= 4 && combinedTitle.toLowerCase().includes(cleanName)) return true
            const kcWords = cleanName.split(/[^a-z0-9]+/).filter((w) => w.length >= 4)
            return cleanedTokens.some((tok) => kcWords.some((kw) => kw.startsWith(tok) || tok.startsWith(kw)))
          })

          try {
            const feedRes = await piazzaRpcPhone('network.get_my_feed', { nid, limit: 35, offset: 0 })
            for (const post of feedRes?.feed ?? []) {
              const cid = post.nr ?? post.id
              if (!cid) continue
              const id = `pz-${nid}-${cid}`
              const old = prevById.get(id)
              const tags: string[] = Array.isArray(post.tags) ? post.tags : []
              out.piazza.push({
                id,
                courseId: matched?.id,
                className: matched?.code || courseNum,
                subject: stripHtml(post.subject) || '(No subject)',
                snippet: stripHtml(post.content_snipet || post.content_snippet || ''),
                body: old?.body,
                links: old?.links,
                replies: old?.replies,
                nid,
                cid: String(cid),
                postedAt: toIso(post.modified ?? post.log?.[0]?.t ?? post.updated) ?? new Date().toISOString(),
                kind: post.type === 'note' ? 'note' : post.type === 'poll' ? 'poll' : 'question',
                instructor: tags.includes('instructor-note') || post.is_i === true,
                pinned: post.pin === 1 || post.pinned === true || tags.includes('pin'),
                url: `https://piazza.com/class/${nid}/post/${cid}`,
                source: 'piazza'
              })
            }
          } catch {
            /* skip class */
          }
        })
      )

      out.piazza.sort((a, b) => b.postedAt.localeCompare(a.postedAt))
      persisted.bySource.piazza = out
      persisted.meta.piazza = {
        connected: true,
        account: user.name || user.email || creds.piazzaEmail || 'Signed in',
        lastSync: new Date().toISOString(),
        lastError: undefined,
        log: [`Synced ${out.piazza.length} posts`]
      }
    } catch (err) {
      persisted.meta.piazza = {
        ...(persisted.meta.piazza ?? {}),
        lastError: err instanceof Error ? err.message : String(err)
      }
      if (throwOnError) throw err
    }
  }

  // ==================== 3. OUTLOOK ====================
  const isOutlookTimeLinePhone = (s: string): boolean =>
    /^yesterday$/i.test(s) ||
    /^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?\d{1,2}:\d{2}\s*(?:AM|PM)$/i.test(s) ||
    /^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/i.test(s) ||
    /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}/i.test(s)

  const parseOutlookTimeLinePhone = (s: string, fallbackIndex: number): string => {
    const now = new Date()
    if (/^yesterday$/i.test(s.trim())) {
      const d = new Date(now)
      d.setDate(d.getDate() - 1)
      return d.toISOString()
    }
    const m = s.match(/^(?:(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?(\d{1,2}):(\d{2})\s*(AM|PM)$/i)
    if (m) {
      const dayStr = m[1]
      let hh = parseInt(m[2], 10)
      const mm = parseInt(m[3], 10)
      const ampm = m[4].toUpperCase()
      if (ampm === 'PM' && hh < 12) hh += 12
      if (ampm === 'AM' && hh === 12) hh = 0
      const d = new Date(now)
      d.setHours(hh, mm, 0, 0)
      if (dayStr) {
        const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
        const targetDow = days.indexOf(dayStr.toLowerCase())
        if (targetDow >= 0) {
          let diff = (d.getDay() - targetDow + 7) % 7
          if (diff === 0 && d.getTime() > now.getTime()) diff = 7
          d.setDate(d.getDate() - diff)
        }
      } else if (d.getTime() > now.getTime()) {
        d.setDate(d.getDate() - 1)
      }
      return d.toISOString()
    }
    const mdSlash = s.match(/^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/i)
    if (mdSlash) {
      const mo = parseInt(mdSlash[1], 10) - 1
      const dy = parseInt(mdSlash[2], 10)
      let yr = mdSlash[3] ? parseInt(mdSlash[3], 10) : now.getFullYear()
      if (yr < 100) yr += 2000
      const d = new Date(yr, mo, dy, 12, 0, 0)
      if (!mdSlash[3] && d.getTime() > now.getTime() + 86400_000) d.setFullYear(yr - 1)
      if (!Number.isNaN(d.getTime())) return d.toISOString()
    }
    const mMon = s.match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})(?:,?\s*(\d{4}))?/i)
    if (mMon) {
      const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
      const mo = months.indexOf(mMon[1].toLowerCase())
      const dy = parseInt(mMon[2], 10)
      const yr = mMon[3] ? parseInt(mMon[3], 10) : now.getFullYear()
      const d = new Date(yr, mo, dy, 12, 0, 0)
      if (!mMon[3] && d.getTime() > now.getTime() + 86400_000) d.setFullYear(yr - 1)
      if (!Number.isNaN(d.getTime())) return d.toISOString()
    }
    return new Date(now.getTime() - fallbackIndex * 3600_000).toISOString()
  }

  interface RawGraphEmail {
    id?: string
    subject?: string
    bodyPreview?: string
    body?: { content?: string }
    from?: { emailAddress?: { name?: string; address?: string } }
    receivedDateTime?: string
    webLink?: string
    importance?: string
  }

  const parseOutlookGraphMessages = (graphMessages: RawGraphEmail[], knownCourses: Course[]): Email[] => {
    const prevById = new Map((persisted.bySource.outlook?.emails ?? []).map((e) => [e.id, e]))
    const out: Email[] = []
    const seenIds = new Set<string>()
    for (const m of graphMessages) {
      const subject = String(m.subject ?? '(No subject)').trim()
      const preview = String(m.bodyPreview ?? '').trim()
      const rawBody = String(m.body?.content ?? '')
      const fullBody = rawBody ? stripHtml(rawBody) : preview
      const links = extractLinksPhone(rawBody || preview)
      const fromAddr = String(m.from?.emailAddress?.address ?? '').trim()
      const fromName = String(m.from?.emailAddress?.name ?? (fromAddr || 'Outlook'))
        .replace(/^\d{7,8}\s+/, '')
        .trim()
      const combined = `${subject} ${preview} ${fromName} ${fromAddr}`
      let courseId: string | undefined
      for (const c of knownCourses) {
        const re = new RegExp(`\\b${c.code.replace(/\s+/g, '\\s*[-_]?\\s*')}\\b`, 'i')
        if (re.test(combined)) {
          courseId = c.id
          break
        }
        if (c.instructor && c.instructor.length >= 5 && fromName.toLowerCase().includes(c.instructor.toLowerCase())) {
          courseId = c.id
          break
        }
      }
      const id = `out-mob-g-${shortHash(String(m.id ?? '') + subject + String(m.receivedDateTime ?? ''))}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const old = prevById.get(id)
      out.push({
        id,
        from: fromAddr,
        fromName,
        subject,
        preview: preview.slice(0, 280),
        body: fullBody || old?.body,
        links: links.length ? links : old?.links,
        convId: String(m.id ?? ''),
        receivedAt: toIso(m.receivedDateTime) ?? old?.receivedAt ?? new Date().toISOString(),
        important: m.importance === 'high' || !!courseId,
        courseId,
        url: m.webLink || 'https://outlook.cloud.microsoft/mail/',
        source: 'outlook'
      })
    }
    out.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    return out.slice(0, 80)
  }

  const parseOutlookDomMessages = (
    domMessages: { id: string; aria: string; text: string }[],
    knownCourses: Course[]
  ): Email[] => {
    const prevById = new Map((persisted.bySource.outlook?.emails ?? []).map((e) => [e.id, e]))
    const raw: Email[] = []
    const seenIds = new Set<string>()
    for (let idx = 0; idx < domMessages.length; idx++) {
      const row = domMessages[idx]
      const rawLines = String(row.text ?? '')
        .replace(/[\uE000-\uF8FF]/g, '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      const lines = rawLines.length > 2 && /^[A-Z0-9]{1,3}$/.test(rawLines[0]) ? rawLines.slice(1) : rawLines
      if (lines.length < 2) continue
      let fromName = (lines[0] ?? 'Outlook')
        .replace(/^\d{7,8}\s+/, '')
        .replace(/^[a-z0-9._-]+\s+(?=[A-Z])/, '')
        .trim()
      let subject = lines[1] ?? '(No subject)'
      let receivedAt = new Date(Date.now() - idx * 60_000).toISOString()
      let previewStartIdx = 2
      let hasExplicitTime = false
      if (isOutlookTimeLinePhone(subject)) {
        receivedAt = parseOutlookTimeLinePhone(subject, idx)
        hasExplicitTime = true
        const ariaParts = String(row.aria ?? '')
          .replace(/^(?:unread|flagged|pinned|collapsed|expanded|has attachment)[,\s]+/gi, '')
          .split(/\s{2,}|,\s+/)
          .map((s) => s.trim())
          .filter((s) => s.length > 1 && !isOutlookTimeLinePhone(s))
        if (ariaParts.length >= 2 && ariaParts[0].toLowerCase() !== lines[0].toLowerCase()) {
          fromName = ariaParts[0].replace(/^\d{7,8}\s+/, '').trim()
          subject = lines[0]
        } else {
          subject = lines[2] && !isOutlookTimeLinePhone(lines[2]) ? lines[2] : lines[0]
          if (subject === lines[2]) previewStartIdx = 3
        }
      } else if (lines[2] && isOutlookTimeLinePhone(lines[2])) {
        receivedAt = parseOutlookTimeLinePhone(lines[2], idx)
        previewStartIdx = 3
        hasExplicitTime = true
      } else if (lines[3] && isOutlookTimeLinePhone(lines[3])) {
        receivedAt = parseOutlookTimeLinePhone(lines[3], idx)
        previewStartIdx = 4
        hasExplicitTime = true
      }
      const preview = lines.slice(previewStartIdx).join(' ').slice(0, 280)
      const combined = `${subject} ${preview} ${fromName}`
      let courseId: string | undefined
      for (const c of knownCourses) {
        const re = new RegExp(`\\b${c.code.replace(/\s+/g, '\\s*[-_]?\\s*')}\\b`, 'i')
        if (re.test(combined)) {
          courseId = c.id
          break
        }
        if (c.instructor && c.instructor.length >= 5 && fromName.toLowerCase().includes(c.instructor.toLowerCase())) {
          courseId = c.id
          break
        }
      }
      const important =
        !!courseId ||
        /flagged|important/i.test(row.aria) ||
        /\b(registrar|zambeel|lms|piazza|sbasse|sdsb|quiz|exam|midterm|final|assignment|deadline|grade|marks|recitation|tutorial|lab|class|classes|lecture|cancelled|canceled|rescheduled|postponed|makeup|venue|room|office hours)\b/i.test(
          combined
        )
      const id = `out-mob-${shortHash((row.id || '') + subject + fromName)}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const old = prevById.get(id)
      raw.push({
        id,
        from: '',
        fromName,
        subject,
        preview,
        body: old?.body,
        links: old?.links,
        convId: String(row.id || ''),
        receivedAt: hasExplicitTime ? receivedAt : (old?.receivedAt ?? receivedAt),
        important,
        courseId,
        url: 'https://outlook.cloud.microsoft/mail/',
        source: 'outlook'
      })
    }
    for (const old of prevById.values()) {
      if (!seenIds.has(old.id) && raw.length < 80) {
        seenIds.add(old.id)
        raw.push(old)
      }
    }
    raw.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    return raw.slice(0, 80)
  }

  const syncOutlookOnPhone = async (
    prefetched?: {
      ok: boolean
      accountName?: string
      messages?: RawGraphEmail[]
      domMessages?: { id: string; aria: string; text: string }[]
    },
    silentBackground = false
  ): Promise<void> => {
    const creds = loadCreds()
    const known = buildState().courses
    const out = persisted.bySource.outlook
      ? { ...emptySource(), events: persisted.bySource.outlook.events, emails: persisted.bySource.outlook.emails }
      : emptySource()

    const skipHeavyWebView =
      !prefetched &&
      out.emails.length >= 25 &&
      Date.now() - lastOutlookWebSyncAt < 5 * 60_000

    if ((prefetched || creds.outlookConnected) && !skipHeavyWebView) {
      try {
        const res = (prefetched ?? (await WebSession.syncOutlook())) as {
          ok: boolean
          expired?: boolean
          accountName?: string
          messages?: RawGraphEmail[]
          domMessages?: { id: string; aria: string; text: string }[]
        }
        if (res.ok) {
          lastOutlookWebSyncAt = Date.now()
          if (Array.isArray(res.messages) && res.messages.length > 0) {
            out.emails = parseOutlookGraphMessages(res.messages, known)
          } else if (Array.isArray(res.domMessages) && res.domMessages.length > 0) {
            out.emails = parseOutlookDomMessages(res.domMessages, known)
          }
          persisted.bySource.outlook = out
          persisted.meta.outlook = {
            connected: true,
            account: res.accountName || persisted.meta.outlook?.account || 'Outlook',
            lastSync: new Date().toISOString(),
            lastError: undefined
          }
        } else if ((res as any).expired && !silentBackground) {
          persisted.meta.outlook = {
            ...(persisted.meta.outlook ?? {}),
            lastError: 'Outlook session expired. Tap Reconnect in Settings.'
          }
        }
      } catch (err) {
        if (!silentBackground) {
          persisted.meta.outlook = {
            ...(persisted.meta.outlook ?? {}),
            lastError: err instanceof Error ? err.message : String(err)
          }
        }
      }
    }
  }

  // ==================== 4. SLACK (FAST NATIVE HTTP + COOKIE BRIDGE!) ====================
  const applySlackPayload = (res: {
    account?: string
    dCookie?: string
    teams?: SlackTeamCred[]
    messages?: RawSlackMsg[]
  }) => {
    const known = buildState().courses
    const prevById = new Map((persisted.bySource.slack?.slack ?? []).map((s) => [s.id, s]))
    const out = emptySource()
    const matchCoursePhone = (txt: string, ws: string) => {
      const hay = `${txt} ${ws}`
      for (const c of known) {
        if (new RegExp(`\\b${c.code.replace(/\s+/g, '\\s*[-_]?\\s*')}\\b`, 'i').test(hay)) return c.id
      }
      return undefined
    }

    for (const m of res.messages ?? []) {
      const cleanText = cleanSlackTextPhone(m.text)
      const links = extractLinksPhone(m.text)
      const isMention =
        (!!m.userId && m.text.includes(`<@${m.userId}>`)) ||
        /<!(channel|here|everyone)>/i.test(m.text) ||
        !!m.isIm
      const tsNum = parseFloat(m.ts || '0')
      const id = `sl-${m.teamId}-${m.channelId}-${m.ts || shortHash(cleanText)}`
      const old = prevById.get(id)
      out.slack.push({
        id,
        workspace: m.workspace,
        channel: m.isIm ? `DM · ${m.author}` : `#${m.channelName}`,
        author: m.author,
        text: cleanText.slice(0, 12_000),
        links: links.length ? links : undefined,
        replies: old?.replies,
        teamId: m.teamId,
        channelId: m.channelId,
        ts: m.ts || undefined,
        replyCount: m.replyCount || undefined,
        postedAt: tsNum > 0 ? new Date(tsNum * 1000).toISOString() : new Date().toISOString(),
        mention: isMention,
        courseId: matchCoursePhone(`${m.channelName} ${cleanText}`, m.workspace),
        url: `https://app.slack.com/client/${m.teamId}/${m.channelId}`,
        source: 'slack'
      })
    }

    out.slack.sort((a, b) => b.postedAt.localeCompare(a.postedAt))
    persisted.bySource.slack = out
    persisted.meta.slack = {
      connected: true,
      account: res.account || (res.teams ?? []).map((t) => t.name).join(', ') || 'Slack',
      lastSync: new Date().toISOString(),
      lastError: undefined
    }

    const creds = loadCreds()
    saveCreds({
      ...creds,
      slackConnected: true,
      ...(res.dCookie ? { slackDCookie: res.dCookie } : {}),
      ...(res.teams?.length ? { slackTeams: res.teams } : {})
    })
  }

  const syncSlackOnPhone = async (prefetched?: {
    ok: boolean
    expired?: boolean
    account?: string
    dCookie?: string
    teams?: SlackTeamCred[]
    messages?: RawSlackMsg[]
  }): Promise<void> => {
    const creds = loadCreds()
    if (!prefetched && !creds.slackConnected && !creds.slackDCookie) return
    try {
      if (!prefetched && creds.slackDCookie) {
        await WebSession.setSlackCookie({ dCookie: creds.slackDCookie }).catch(() => undefined)
      }
      let res =
        prefetched ??
        (await WebSession.syncSlack({
          dCookie: creds.slackDCookie || '',
          teamsJson: creds.slackTeams?.length ? JSON.stringify(creds.slackTeams) : ''
        }))
      if (!res.ok && res.expired && !prefetched && creds.slackDCookie) {
        // Retry without stale xoxc- tokens so WebSession re-bootstraps workspace tokens from backed-up d-cookie
        res = await WebSession.syncSlack({ dCookie: creds.slackDCookie, teamsJson: '' })
      }
      if (res.ok) {
        applySlackPayload(res)
      } else if (res.expired) {
        persisted.meta.slack = {
          ...(persisted.meta.slack ?? {}),
          lastError: 'Slack session expired. Tap Reconnect in Settings.'
        }
      }
    } catch (err) {
      persisted.meta.slack = {
        ...(persisted.meta.slack ?? {}),
        lastError: err instanceof Error ? err.message : String(err)
      }
    }
  }

  const updateZambeelMeta = (data: SourceData): void => {
    const parts: string[] = []
    if (data.sessions.length > 0) parts.push(`${data.sessions.length} weekly slots`)
    if (data.grades.length > 0) parts.push(`${data.grades.length} grades`)
    if (data.items.length > 0) parts.push(`${data.items.length} exams`)
    if (data.zambeelSummary?.cgpa) parts.push(`CGPA ${data.zambeelSummary.cgpa.toFixed(2)}`)
    persisted.meta.zambeel = {
      connected: parts.length > 0 || data.courses.length > 0,
      account: parts.join(' · ') || undefined,
      lastSync: new Date().toISOString(),
      lastError: undefined,
      log: [parts.join(', ') || 'Synced']
    }
  }

  const mergeZambeelOnPhone = (bundle: ZambeelParsedBundle, replaceAutoSessions = false): void => {
    const data = persisted.bySource.zambeel ?? emptySource()

    const cMap = new Map<string, Course>(
      data.courses
        .filter((c) => !isBogusCourseId(c.id))
        .map((c) => [
          c.id,
          {
            ...c,
            section: c.section && /^([SLRT]\d{1,2}|0?\d{1,2})$/i.test(c.section) ? c.section : undefined
          }
        ])
    )
    for (const nc of bundle.courses) {
      if (isBogusCourseId(nc.id)) continue
      const ex = cMap.get(nc.id)
      if (!ex) {
        cMap.set(nc.id, nc)
      } else {
        if ((ex.name === ex.code || ex.name.length < 4 || nc.name.length > ex.name.length) && nc.name && nc.name !== nc.code) ex.name = nc.name
        if (nc.credits) ex.credits = nc.credits
        if (nc.section) ex.section = nc.section
        if (nc.instructor && (!ex.instructor || nc.instructor.length < ex.instructor.length)) ex.instructor = nc.instructor
        if (nc.officialGrade) ex.officialGrade = nc.officialGrade
        if (nc.zambeelStanding !== undefined) ex.zambeelStanding = nc.zambeelStanding
        if (nc.term) ex.term = nc.term
        if (nc.isFutureTerm !== undefined) ex.isFutureTerm = nc.isFutureTerm
      }
    }
    data.courses = [...cMap.values()]

    if (bundle.sessions.length > 0) {
      if (replaceAutoSessions) {
        const manualSessions = data.sessions.filter((s) => s.id.includes(':manual:'))
        const sMap = new Map(manualSessions.map((s) => [s.id, s]))
        for (const ns of bundle.sessions) sMap.set(ns.id, ns)
        data.sessions = [...sMap.values()]
      } else {
        const sMap = new Map(data.sessions.map((s) => [s.id, s]))
        for (const ns of bundle.sessions) sMap.set(ns.id, ns)
        data.sessions = [...sMap.values()]
      }
    }

    if (bundle.grades.length > 0) {
      const nowMs = Date.now()
      const fallbackPastIso = new Date(nowMs - 21 * 86400_000).toISOString()
      const hadExistingGrades = data.grades.length > 0
      const gMap = new Map(
        data.grades.map((g) => {
          const ms = Date.parse(g.releasedAt)
          return [g.id, !Number.isFinite(ms) || ms > nowMs ? { ...g, releasedAt: fallbackPastIso } : g]
        })
      )
      for (const ng of bundle.grades) {
        const old = gMap.get(ng.id)
        const ngMs = ng.releasedAt ? Date.parse(ng.releasedAt) : NaN
        const oldMs = old?.releasedAt ? Date.parse(old.releasedAt) : NaN
        let releasedAt: string
        if (Number.isFinite(ngMs) && ngMs <= nowMs) {
          releasedAt = ng.releasedAt
        } else if (old && Number.isFinite(oldMs) && oldMs <= nowMs && old.score === ng.score) {
          releasedAt = old.releasedAt
        } else if (hadExistingGrades && (!old || old.score !== ng.score)) {
          releasedAt = new Date(nowMs).toISOString()
        } else {
          releasedAt = fallbackPastIso
        }
        gMap.set(ng.id, { ...ng, releasedAt })
      }
      data.grades = [...gMap.values()]
    }

    if (bundle.items.length > 0) {
      const iMap = new Map(data.items.map((i) => [i.id, i]))
      for (const ni of bundle.items) iMap.set(ni.id, ni)
      data.items = [...iMap.values()]
    }

    if (bundle.events.length > 0) {
      const eMap = new Map(data.events.map((e) => [e.id, e]))
      for (const ne of bundle.events) eMap.set(ne.id, ne)
      data.events = [...eMap.values()]
    }

    if (bundle.summary) {
      data.zambeelSummary = { ...(data.zambeelSummary ?? {}), ...bundle.summary }
    }

    persisted.bySource.zambeel = data
    updateZambeelMeta(data)
  }

  const syncZambeelOnPhone = async (throwOnError = false, silentBackground = false): Promise<void> => {
    const creds = loadCreds()
    const fallbackUser = creds.zambeelUser || (creds.lmsUser ? creds.lmsUser.replace(/@.*$/, '') : '')
    const fallbackPass = creds.zambeelPass || creds.lmsPass || ''
    if (!fallbackUser && !creds.zambeelWebConnected) return
    const existing = persisted.bySource.zambeel
    const hasLegacyUndated = !!existing?.sessions.some((s) => !s.id.includes(':manual:') && !s.startDate)
    const hasCachedZambeel =
      !!existing && (existing.sessions.length > 0 || existing.grades.length > 0 || existing.courses.length > 0)
    if (!throwOnError && hasCachedZambeel && !hasLegacyUndated && Date.now() - lastZambeelSyncAt < 30 * 60_000) {
      return
    }
    try {
      const res = await WebSession.syncZambeel({
        username: fallbackUser,
        password: fallbackPass
      })
      if (res.ok && res.text) {
        lastZambeelSyncAt = Date.now()
        const bundle = parseZambeelBundle(res.text, buildState().courses)
        mergeZambeelOnPhone(bundle, true)
      } else if (res.expired && creds.zambeelWebConnected && !fallbackUser && !silentBackground) {
        persisted.meta.zambeel = {
          ...(persisted.meta.zambeel ?? {}),
          lastError: 'Zambeel session expired. Tap Sync Zambeel to sign in.'
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!silentBackground) {
        persisted.meta.zambeel = {
          ...(persisted.meta.zambeel ?? {}),
          lastError: msg
        }
      }
      if (throwOnError) throw err
    }
  }

  // Deduplicated syncAll: first ensures LMS courses exist so Piazza/Outlook/Slack/Zambeel can tag courses accurately
  const syncAll = async (): Promise<AppState> => {
    if (syncingPromise) return syncingPromise
    syncingPromise = (async () => {
      await checkAndApplyUsbImport()
      await checkAndApplyBgSnapshot()
      await syncLmsOnPhone().catch(() => undefined)
      await Promise.allSettled([
        syncPiazzaOnPhone(),
        syncOutlookOnPhone(),
        syncSlackOnPhone(),
        syncZambeelOnPhone()
      ])
      return emit()
    })().finally(() => {
      syncingPromise = null
    })
    return syncingPromise
  }

  // Full background sync invoked by HubKeepAliveService AlarmManager wakeups while WebView timers are temporarily unfrozen
  const runBackgroundFullSync = async (): Promise<void> => {
    if (syncingPromise) {
      await syncingPromise.catch(() => undefined)
      return
    }
    syncingPromise = (async () => {
      const snapChanged = await checkAndApplyBgSnapshot()
      if (snapChanged) emit()
      await syncLmsOnPhone().catch(() => undefined)
      emit()
      await Promise.allSettled([
        syncPiazzaOnPhone(),
        syncSlackOnPhone(),
        syncOutlookOnPhone(undefined, true),
        syncZambeelOnPhone(false, true)
      ])
      return emit()
    })().finally(() => {
      syncingPromise = null
    })
    await syncingPromise.catch(() => undefined)
  }

  ;(window as any).__lumsRunBackgroundFullSync = () => {
    void runBackgroundFullSync()
  }

  // Check for USB import / background snapshot & apply saved background-running preference safely after Bridge init
  setTimeout(() => {
    void checkAndApplyUsbImport()
    void checkAndApplyBgSnapshot().then((changed) => {
      if (changed) emit()
    })
    syncNativeBgSchedule(false)
  }, 700)

  const hydrateBgSnapshotOnResume = (): void => {
    void checkAndApplyBgSnapshot().then((changed) => {
      if (changed) emit()
    })
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      hydrateBgSnapshotOnResume()
    }
  })

  // Dispatched directly from MainActivity.onResume() when unlocking/reopening LUMS Hub on Android
  window.addEventListener('lumshub:resume', hydrateBgSnapshotOnResume)

  // Triggered by Android's persistent HubKeepAliveService tick while app process stays alive in background
  window.addEventListener('lumshub:bgtick', () => {
    void runBackgroundFullSync()
  })

  const api: HubApi = {
    getState: async () => {
      await checkAndApplyUsbImport()
      await checkAndApplyBgSnapshot()
      return buildState()
    },
    syncNow: syncAll,
    setDone: async (itemId, done) => {
      if (done) persisted.user.done[itemId] = new Date().toISOString()
      else delete persisted.user.done[itemId]
      return emit()
    },
    markRead: async (ids) => {
      for (const id of ids) persisted.user.read[id] = true
      return emit()
    },
    addTodo: async (todo: NewTodo) => {
      const manual = persisted.bySource.manual ?? emptySource()
      manual.items.push({
        id: `manual:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
        courseId: todo.courseId,
        title: todo.title,
        type: todo.type ?? 'todo',
        due: todo.due,
        description: todo.description,
        source: 'manual'
      })
      persisted.bySource.manual = manual
      return emit()
    },
    deleteTodo: async (id) => {
      const manual = persisted.bySource.manual
      if (manual) manual.items = manual.items.filter((i) => i.id !== id)
      return emit()
    },
    updateSettings: async (patch) => {
      const toggledBgOn = patch.mobileBackgroundSync === true && !persisted.settings.mobileBackgroundSync
      persisted.settings = { ...persisted.settings, ...patch }
      if (
        patch.mobileBackgroundSync !== undefined ||
        patch.syncIntervalMin !== undefined ||
        patch.notifyHoursBefore !== undefined
      ) {
        syncNativeBgSchedule(toggledBgOn)
      }
      return emit()
    },
    openExternal: async (url) => {
      window.open(url, '_blank', 'noopener,noreferrer')
    },
    connect: async (id) => {
      if (id === 'outlook') {
        lastOutlookWebSyncAt = 0
        const res = await WebSession.connectOutlook()
        if (res.ok) {
          saveCreds({ ...loadCreds(), outlookConnected: true })
          await syncOutlookOnPhone(res)
          return emit()
        }
        return buildState()
      }
      if (id === 'slack') {
        const res = await WebSession.connectSlack({ mode: 'email' })
        if (res.ok) {
          saveCreds({ ...loadCreds(), slackConnected: true })
          await syncSlackOnPhone(res)
          return emit()
        }
        return buildState()
      }
      if (id === 'zambeel') {
        lastZambeelSyncAt = 0
        const res = await WebSession.connectZambeel()
        if (res.ok && res.text) {
          saveCreds({ ...loadCreds(), zambeelWebConnected: true })
          const bundle = parseZambeelBundle(res.text, buildState().courses)
          mergeZambeelOnPhone(bundle)
          // Also run full 4-component + subject gradebook scan with the newly authenticated session!
          await syncZambeelOnPhone(true).catch(() => undefined)
          return emit()
        }
        return buildState()
      }
      if (id === 'piazza') {
        const res = await WebSession.connectPiazza()
        if (res.ok && res.sessionId) {
          saveCreds({ ...loadCreds(), piazzaSessionId: res.sessionId })
          await syncPiazzaOnPhone(true)
          return emit()
        }
        return buildState()
      }
      return buildState()
    },
    loginLmsWithCredentials: async (username, password) => {
      saveCreds({ ...loadCreds(), lmsUser: username.trim(), lmsPass: password })
      syncNativeBgSchedule()
      await syncLmsOnPhone(true)
      return emit()
    },
    loginZambeelWithCredentials: async (username, password) => {
      lastZambeelSyncAt = 0
      saveCreds({ ...loadCreds(), zambeelUser: username.trim(), zambeelPass: password, zambeelWebConnected: true })
      syncNativeBgSchedule(false)
      await syncZambeelOnPhone(true)
      return emit()
    },
    loginPiazzaWithCredentials: async (email, password) => {
      saveCreds({ ...loadCreds(), piazzaEmail: email.trim(), piazzaPass: password })
      await syncPiazzaOnPhone(true)
      return emit()
    },
    reviewProseItem: async (itemId: string, action: 'confirm' | 'dismiss' | 'edit', patch?: ProseReviewPatch) => {
      if (!persisted.user.dismissedProse) persisted.user.dismissedProse = {}
      if (!persisted.user.confirmedProse) persisted.user.confirmedProse = {}
      if (action === 'dismiss') {
        persisted.user.dismissedProse[itemId] = true
        delete persisted.user.confirmedProse[itemId]
      } else if (action === 'confirm') {
        delete persisted.user.dismissedProse[itemId]
        persisted.user.confirmedProse[itemId] = persisted.user.confirmedProse[itemId] ?? {}
      } else if (action === 'edit') {
        delete persisted.user.dismissedProse[itemId]
        persisted.user.confirmedProse[itemId] = {
          ...(persisted.user.confirmedProse[itemId] ?? {}),
          ...(patch ?? {})
        }
      }
      return emit()
    },
    setGradeStats: async (gradeId: string, stats: GradeStatOverride | null) => {
      if (!persisted.user.gradeStats) persisted.user.gradeStats = {}
      if (!stats || (stats.mean === undefined && stats.sd === undefined && stats.median === undefined)) {
        delete persisted.user.gradeStats[gradeId]
      } else {
        persisted.user.gradeStats[gradeId] = stats
      }
      return emit()
    },
    disconnect: async (id) => {
      const creds = loadCreds()
      if (id === 'lms') {
        delete creds.lmsUser
        delete creds.lmsPass
      } else if (id === 'piazza') {
        delete creds.piazzaEmail
        delete creds.piazzaPass
        delete creds.piazzaSessionId
        await WebSession.disconnectWeb({ service: 'piazza' }).catch(() => undefined)
      } else if (id === 'outlook') {
        lastOutlookWebSyncAt = 0
        delete creds.outlookConnected
        await WebSession.disconnectWeb({ service: 'outlook' }).catch(() => undefined)
      } else if (id === 'slack') {
        delete creds.slackConnected
        delete creds.slackDCookie
        delete creds.slackTeams
        await WebSession.disconnectWeb({ service: 'slack' }).catch(() => undefined)
      } else if (id === 'zambeel') {
        lastZambeelSyncAt = 0
        delete creds.zambeelUser
        delete creds.zambeelPass
        delete creds.zambeelWebConnected
        await WebSession.disconnectWeb({ service: 'zambeel' }).catch(() => undefined)
      }
      saveCreds(creds)
      if (id === 'lms') syncNativeBgSchedule()
      delete persisted.bySource[id]
      delete persisted.meta[id]
      return emit()
    },
    addClassSessions: async (sessions) => {
      const z = persisted.bySource.zambeel ?? emptySource()
      for (const s of sessions) {
        z.sessions.push({ ...s, id: `zambeel:manual:${Date.now()}:${Math.random().toString(36).slice(2, 6)}` })
      }
      persisted.bySource.zambeel = z
      persisted.meta.zambeel = {
        connected: z.sessions.length > 0,
        account: `${z.sessions.length} weekly slots`,
        lastSync: new Date().toISOString()
      }
      return emit()
    },
    deleteClassSession: async (sessionId) => {
      const z = persisted.bySource.zambeel
      if (z) z.sessions = z.sessions.filter((s) => s.id !== sessionId)
      return emit()
    },
    openResource: async (r) => {
      window.open(r.url, '_blank', 'noopener,noreferrer')
      return r.url
    },
    downloadResource: async (r) => {
      window.open(r.url, '_blank', 'noopener,noreferrer')
      return r.url
    },
    getInboxDetail: async (kind, id) => {
      if (kind === 'piazza') {
        const post = (persisted.bySource.piazza?.piazza ?? []).find((p) => p.id === id)
        if (!post) return { body: '' }
        if (post.nid && post.cid) {
          try {
            const r = await piazzaRpcPhone('content.get', { cid: post.cid, nid: post.nid })
            const hist = Array.isArray(r?.history) ? r.history[0] : null
            const rawHtml = String(hist?.content ?? r?.content ?? '')
            const body = stripHtml(rawHtml) || post.snippet
            const links = extractLinksPhone(rawHtml || body)
            const replies: InboxReply[] = []
            for (const ch of Array.isArray(r?.children) ? r.children : []) {
              if (ch.type === 'i_answer' || ch.type === 's_answer') {
                const h = Array.isArray(ch.history) ? ch.history[0] : null
                const chHtml = String(h?.content ?? ch.subject ?? '')
                const b = stripHtml(chHtml)
                if (b) {
                  replies.push({
                    author: ch.type === 'i_answer' ? 'Instructor Answer' : 'Student Answer',
                    role: ch.type === 'i_answer' ? 'Instructor' : 'Student',
                    body: b,
                    postedAt: toIso(ch.updated ?? ch.created) ?? undefined,
                    links: extractLinksPhone(chHtml)
                  })
                }
              } else if (ch.type === 'followup') {
                const fHtml = String(ch.subject ?? '')
                const b = stripHtml(fHtml)
                if (b)
                  replies.push({
                    author: 'Follow-up',
                    body: b,
                    postedAt: toIso(ch.created) ?? undefined,
                    links: extractLinksPhone(fHtml)
                  })
              }
            }
            post.body = body
            post.links = links
            post.replies = replies
            emit()
            return { body, links, replies }
          } catch {
            /* fallback */
          }
        }
        return { body: post.body || post.snippet, links: post.links, replies: post.replies }
      }
      if (kind === 'email') {
        const em = (persisted.bySource.outlook?.emails ?? []).find((e) => e.id === id)
        if (!em) return { body: '' }
        if (!em.body || em.body.length <= em.preview.length + 20) {
          try {
            const res = await WebSession.fetchOutlookEmail({
              convId: em.convId,
              subject: em.subject,
              sender: em.fromName
            })
            if (res.ok && res.text) {
              em.body = res.text
              const domLinks = (res.links ?? []).flatMap((l) => extractLinksPhone(`<${l.url}|${l.label}>`))
              const inlineLinks = extractLinksPhone(res.text)
              const merged = [...domLinks, ...inlineLinks].filter(
                (v, i, arr) => arr.findIndex((x) => x.url === v.url) === i
              )
              if (merged.length) em.links = merged
              emit()
            }
          } catch {
            /* fallback */
          }
        }
        return { body: em.body || em.preview, links: em.links }
      }

      // Slack full thread reader on phone
      const sm = (persisted.bySource.slack?.slack ?? []).find((s) => s.id === id)
      if (!sm) return { body: '' }
      if (sm.channelId && sm.ts && (!sm.replies || sm.replies.length === 0)) {
        const team = (loadCreds().slackTeams ?? []).find((t) => t.id === sm.teamId)
        if (team?.token) {
          try {
            const th = await WebSession.fetchSlackThread({
              token: team.token,
              channelId: sm.channelId,
              ts: sm.ts
            })
            if (th.ok && Array.isArray(th.replies)) {
              sm.replies = th.replies.map((r) => {
                const tsN = parseFloat(r.ts || '0')
                return {
                  author: r.author,
                  body: cleanSlackTextPhone(r.text),
                  postedAt: tsN > 0 ? new Date(tsN * 1000).toISOString() : undefined,
                  links: extractLinksPhone(r.text)
                }
              })
              emit()
            }
          } catch {
            /* fallback */
          }
        }
      }
      return { body: sm.text || '', links: sm.links, replies: sm.replies }
    },
    syncToUsbPhone: async () => ({ ok: false, message: 'Only available on desktop' }),
    checkForUpdates: async (silent = true): Promise<UpdateInfo> => {
      try {
        const res = await CapacitorHttp.get({
          url: RELEASES_API_URL,
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `LUMS-Hub-Mobile/${APP_VERSION}`
          }
        })
        if (res.status !== 200 || !res.data) {
          if (!silent) throw new Error(`HTTP ${res.status}`)
          return { currentVersion: APP_VERSION, latestVersion: APP_VERSION, hasUpdate: false, releaseUrl: RELEASES_PAGE_URL }
        }
        const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data
        return parseGitHubReleaseJson(json, APP_VERSION)
      } catch (err) {
        if (!silent) throw err
        return { currentVersion: APP_VERSION, latestVersion: APP_VERSION, hasUpdate: false, releaseUrl: RELEASES_PAGE_URL }
      }
    },
    installUpdate: async (info: UpdateInfo) => {
      if (Capacitor.getPlatform() === 'android' && info.androidApkUrl) {
        const res = await WebSession.installApkUpdate({ url: info.androidApkUrl })
        return {
          ok: res.ok,
          message: res.message || "Tap 'Update' in the Android prompt — all your accounts & courses stay saved!"
        }
      }
      if (Capacitor.getPlatform() === 'ios' && info.iosIpaUrl) {
        window.open(`sidestore://install?url=${encodeURIComponent(info.iosIpaUrl)}`, '_blank')
        setTimeout(() => {
          window.open(info.iosIpaUrl!, '_blank', 'noopener,noreferrer')
        }, 650)
        return {
          ok: true,
          message: 'Opened in SideStore / Safari — re-installing keeps all your saved data & Keychain credentials intact.'
        }
      }
      window.open(info.releaseUrl || RELEASES_PAGE_URL, '_blank', 'noopener,noreferrer')
      return { ok: true, message: 'Opened update download in browser.' }
    },
    onUpdateProgress: (cb) => {
      const handler = (e: Event) => {
        const d = (e as CustomEvent<{ percent: number; stage: string }>).detail
        if (d) cb(d)
      }
      window.addEventListener('lumshub:update-progress', handler)
      return () => window.removeEventListener('lumshub:update-progress', handler)
    },
    onStateChanged: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  }

  ;(window as any).__lumsHubAndroidPiazzaBrowser = async () => {
    const res = await WebSession.connectPiazza()
    if (res.ok && res.sessionId) {
      saveCreds({ ...loadCreds(), piazzaSessionId: res.sessionId })
      await syncPiazzaOnPhone()
      emit()
    }
  }

  ;(window as any).__lumsHubAndroidSlackLogin = async (
    mode: 'email' | 'workspace'
  ): Promise<{ ok: boolean; cancelled?: boolean }> => {
    const res = await WebSession.connectSlack({ mode })
    if (res.ok) {
      saveCreds({ ...loadCreds(), slackConnected: true })
      await syncSlackOnPhone(res)
      emit()
      return { ok: true }
    }
    return { ok: false, cancelled: !!res.cancelled }
  }

  ;(window as any).__lumsHubAndroidSlackCookie = async (rawCookie: string) => {
    const cleaned = rawCookie.trim().replace(/^d=/i, '').split(';')[0].trim()
    if (!cleaned.includes('xoxd-')) {
      throw new Error('Slack d-cookie should start with xoxd-…')
    }
    await WebSession.setSlackCookie({ dCookie: cleaned })
    const res = await WebSession.syncSlack({ dCookie: cleaned })
    if (!res.ok) {
      throw new Error('Could not verify Slack cookie — check the value or use Email Code sign-in.')
    }
    await syncSlackOnPhone(res)
    emit()
  }

  ;(window as any).hub = api
  ;(window as any).hubNav = {
    onNavigate: () => () => undefined
  }
}
