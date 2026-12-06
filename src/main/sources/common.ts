import { BrowserWindow, session, type Session } from 'electron'
import type { Course, ItemType } from '../../shared/types'

/** A function that returns true once the user is signed in. Receives the sign-in window so it can inspect the live page too. */
export type AuthCheck = (win?: BrowserWindow) => Promise<boolean>

export function partition(id: string): Session {
  return session.fromPartition(`persist:${id}`)
}

/**
 * Promote session-only cookies (no expirationDate) to persistent 30-day cookies
 * in the sandboxed partition, so restarting LUMS Hub does not log you out of Sakai/Piazza.
 */
export async function persistSessionCookies(ses: Session, domainSubstring: string): Promise<void> {
  try {
    const cookies = await ses.cookies.get({})
    const exp = Math.floor(Date.now() / 1000) + 90 * 24 * 3600
    for (const c of cookies) {
      if (!c.domain || !c.domain.includes(domainSubstring)) continue
      if (c.session || !c.expirationDate) {
        const host = c.domain.replace(/^\./, '')
        const url = `https://${host}${c.path || '/'}`
        await ses.cookies
          .set({
            url,
            name: c.name,
            value: c.value,
            domain: c.hostOnly ? undefined : c.domain,
            path: c.path || '/',
            secure: c.secure,
            httpOnly: c.httpOnly,
            sameSite: c.sameSite === 'unspecified' ? undefined : c.sameSite,
            expirationDate: exp
          })
          .catch(() => undefined)
      }
    }
    await ses.cookies.flushStore().catch(() => undefined)
  } catch {
    /* ignore */
  }
}

/**
 * Opens a normal browser window on the platform's own sign-in page.
 * You type your password (and any 2FA) into the real LUMS / Piazza page;
 * the app never sees it. Resolves true once signed in, false if the window is closed.
 */
export function openSignInWindow(opts: {
  partitionId: string
  url: string
  title: string
  check: AuthCheck
  parent?: BrowserWindow | null
}): Promise<boolean> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1020,
      height: 760,
      title: opts.title,
      parent: opts.parent ?? undefined,
      autoHideMenuBar: true,
      webPreferences: { partition: `persist:${opts.partitionId}`, contextIsolation: true, nodeIntegration: false }
    })
    let done = false
    let checking = false
    const finish = async (ok: boolean) => {
      if (done) return
      done = true
      clearInterval(timer)
      if (!win.isDestroyed()) win.close()
      resolve(ok)
    }
    const tryCheck = async () => {
      if (done || checking || win.isDestroyed()) return
      checking = true
      try {
        if (await opts.check(win)) await finish(true)
      } catch {
        /* not yet */
      } finally {
        checking = false
      }
    }
    const timer = setInterval(tryCheck, 1500)
    win.webContents.on('did-navigate', tryCheck)
    win.webContents.on('did-navigate-in-page', tryCheck)
    win.webContents.on('did-finish-load', tryCheck)
    // SSO pages sometimes open pop-ups; keep them in the same signed-in session
    win.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: { partition: `persist:${opts.partitionId}` } }
    }))
    win.on('closed', async () => {
      if (done) return
      // Even if the user closed the window manually right after logging in, check if they're actually signed in!
      try {
        const ok = await opts.check()
        await finish(ok)
      } catch {
        await finish(false)
      }
    })
    win.loadURL(opts.url)
  })
}

/**
 * Tries to renew an expired session without bothering you, by quietly loading the
 * sign-in page. This works when the university's single sign-on still remembers you.
 */
export function silentSignIn(opts: { partitionId: string; url: string; check: AuthCheck; timeoutMs?: number }): Promise<boolean> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { partition: `persist:${opts.partitionId}`, contextIsolation: true, nodeIntegration: false }
    })
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearInterval(timer)
      clearTimeout(timeout)
      if (!win.isDestroyed()) win.destroy()
      resolve(ok)
    }
    const timer = setInterval(async () => {
      try {
        if (await opts.check(win)) finish(true)
      } catch {
        /* keep waiting */
      }
    }, 1500)
    const timeout = setTimeout(() => finish(false), opts.timeoutMs ?? 20_000)
    win.loadURL(opts.url).catch(() => undefined)
  })
}

export class AuthError extends Error {}

/** GET a JSON document using the signed-in session's cookies (always bypassing HTTP cache). */
export async function getJson<T = any>(ses: Session, url: string): Promise<T> {
  const res = await ses.fetch(url, {
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }
  })
  const type = res.headers.get('content-type') ?? ''
  if (res.status === 401 || res.status === 403) throw new AuthError(`Not signed in (${res.status})`)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${new URL(url).pathname}`)
  if (!type.includes('json')) {
    // Usually means we were redirected to a login page
    throw new AuthError('Got a web page instead of data (probably signed out)')
  }
  return (await res.json()) as T
}

// ---------- helpers shared by sources ----------

const COURSE_COLORS = ['#4f7290', '#b8862b', '#5a8a5e', '#b5654a', '#8a5a7a', '#5f8a8b', '#9a6b3f', '#6b6f9a', '#7a8a4f']

export function colorFor(key: string): string {
  let h = 0
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COURSE_COLORS[h % COURSE_COLORS.length]
}

/** Pull a course code like "CS 100" out of any title. */
export function parseCourseCode(text: string): { code: string; key: string } | null {
  const m = text.toUpperCase().match(/\b([A-Z]{2,5})\s*[-_ ]?\s*(\d{3,4}[A-Z]?)\b/)
  if (!m) return null
  if (/^(FALL|SPRG|SUMM|WINT|YEAR|TERM|SECT|ROOM|WEEK|PART|PAGE|HTTP)$/.test(m[1])) return null
  return { code: `${m[1]} ${m[2]}`, key: `${m[1]}${m[2]}` }
}

/** Stable id used to merge the same course across LMS, Piazza, etc. */
export function courseIdFor(code: { key: string } | null, fallback: string): string {
  return code ? `course:${code.key}` : `course:${fallback}`
}

export function cleanInstructor(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined
  const s = raw
    .trim()
    // Strip leading LUMS userId/eid before a capitalized full name, e.g. "adam.zaman Adam Zaman Chaudhry"
    .replace(/^[a-z0-9._-]+(?:@[a-z0-9.-]+)?\s+(?=[A-Z])/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return s || undefined
}

export function makeCourse(title: string, fallbackId: string, source: Course['source'], extra: Partial<Course> = {}): Course {
  const code = parseCourseCode(title)
  let name = title
  if (code) {
    name = title
      // Strip parenthetical section/code tags like "(CS  100 S2-Lecture)" or "( R2-Recitation)"
      .replace(
        /\(\s*(?:[A-Za-z]{2,5}\s*[-_ ]?\s*\d{3,4}[A-Za-z]?\s*)?(?:[SLR]\d+\s*[-–]\s*[^)]*|lecture|laboratory|lab|recitation|tutorial|section[^)]*)\)/gi,
        ''
      )
      // Strip leading 4-digit LUMS term code + school code, e.g. "2601 SSE " or "2601 SHSS "
      .replace(/^\s*\d{4}\s+(?:SSE|SHSS|SDSB|MGSHSS|SAHSOL|SOE)\s+/i, '')
      .replace(/\b[A-Za-z]{2,5}\s*[-_ ]?\s*\d{3,4}[A-Za-z]?\b/, '')
      .replace(/\((spring|fall|summer|winter)[^)]*\)/gi, '')
      .replace(/\b(spring|fall|summer|winter)\s*\d{2,4}\b/gi, '')
      .replace(/\(\s*\)/g, '')
      .replace(/\bProblem Sol\b/i, 'Problem Solving')
      .replace(/^[\s\-–:|,.]+|[\s\-–:|,.]+$/g, '')
      .replace(/\s{2,}/g, ' ')
  }
  const id = courseIdFor(code, fallbackId)
  const cleanedExtra: Partial<Course> = { ...extra }
  if (cleanedExtra.instructor !== undefined) {
    cleanedExtra.instructor = cleanInstructor(cleanedExtra.instructor)
  }
  return {
    id,
    code: code?.code ?? title.slice(0, 14),
    name: name || title,
    color: colorFor(code?.key ?? fallbackId),
    source,
    ...cleanedExtra
  }
}

export function toIso(v: unknown): string | undefined {
  if (v == null || v === '') return undefined
  if (typeof v === 'number') {
    if (!isFinite(v) || v <= 0) return undefined
    return new Date(v < 1e12 ? v * 1000 : v).toISOString()
  }
  if (typeof v === 'string') {
    const n = Number(v)
    if (!isNaN(n)) return toIso(n)
    const d = new Date(v)
    return isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const cand = [o.time, o.epochMilli, o.millis, o.epochSecond].find((x) => x != null && x !== '' && Number(x) > 0)
    return cand !== undefined ? toIso(cand) : undefined
  }
  return undefined
}

export function stripHtml(html: string | undefined | null): string {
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

export function extractLinks(htmlOrText: string | undefined | null): { label: string; url: string }[] {
  if (!htmlOrText) return []
  const seen = new Set<string>()
  const out: { label: string; url: string }[] = []

  const push = (url: string, label?: string) => {
    const cleanUrl = url
      .replace(/&amp;/g, '&')
      .replace(/[),.;:]+$/, '')
      .trim()
    if (!/^https?:\/\//i.test(cleanUrl)) return
    if (/^(https?:\/\/schemas\.|https?:\/\/www\.w3\.org)/i.test(cleanUrl)) return
    if (seen.has(cleanUrl)) return
    seen.add(cleanUrl)
    let cleanLabel = stripHtml(label || '').replace(/\s+/g, ' ').trim()
    if (!cleanLabel || cleanLabel.length > 72 || /^https?:\/\//i.test(cleanLabel)) {
      try {
        const u = new URL(cleanUrl)
        cleanLabel = u.hostname.replace(/^www\./, '') + (u.pathname && u.pathname !== '/' ? u.pathname.slice(0, 28) : '')
      } catch {
        cleanLabel = cleanUrl.slice(0, 48)
      }
    }
    out.push({ label: cleanLabel, url: cleanUrl })
  }

  // 1) HTML anchors <a href="...">text</a>
  const aRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = aRe.exec(htmlOrText)) !== null) {
    push(m[1], m[2])
  }

  // 2) Bare URLs in plain text
  const urlRe = /https?:\/\/[^\s<>"'`]+/gi
  while ((m = urlRe.exec(htmlOrText)) !== null) {
    push(m[0])
  }

  return out.slice(0, 25)
}

export function guessType(title: string): ItemType {
  const t = title.toLowerCase()
  if (/\b(mid\s*-?term|final|exam|test)\b/.test(t)) return 'exam'
  if (/\bquiz\b/.test(t)) return 'quiz'
  if (/\blab\b/.test(t)) return 'lab'
  if (/\b(project|proposal|presentation|report)\b/.test(t)) return 'project'
  return 'assignment'
}

export function shortHash(s: string): string {
  let h = 5381
  for (const ch of s) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0
  return h.toString(36)
}
