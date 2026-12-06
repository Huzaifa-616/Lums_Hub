import type { BrowserWindow } from 'electron'
import type { Course, InboxDetail, InboxReply, PiazzaPost, SourceData } from '../../shared/types'
import type { Store } from '../store'
import { emptySourceData } from '../store'
import type { DataSource, SyncLog } from '../hub'
import {
  AuthError,
  extractLinks,
  makeCourse,
  openSignInWindow,
  partition,
  persistSessionCookies,
  silentSignIn,
  stripHtml,
  toIso
} from './common'

const BASE = 'https://piazza.com'
const PARTITION = 'piazza'
const SECRET_CREDS = 'piazza.creds'

type Any = Record<string, any>

export class PiazzaSource implements DataSource {
  id = 'piazza' as const
  label = 'Piazza'

  constructor(
    private store: Store,
    private parent: () => BrowserWindow | null,
    private getKnownCourses: () => Course[] = () => []
  ) {}

  private get ses() {
    return partition(PARTITION)
  }

  isConnected(): boolean {
    return !!this.store.meta('piazza').connected || !!this.store.getSecret(SECRET_CREDS)
  }

  private getCreds(): { email: string; password: string } | null {
    const raw = this.store.getSecret(SECRET_CREDS)
    if (!raw) return null
    try {
      const p = JSON.parse(raw)
      if (p?.email && p?.password) return { email: String(p.email), password: String(p.password) }
    } catch {
      /* ignore */
    }
    return null
  }

  private async rpcLogin(email: string, password: string): Promise<'ok' | 'invalid' | 'offline'> {
    try {
      const aid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      const res = await this.ses.fetch(`${BASE}/logic/api?method=user.login&aid=${aid}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ method: 'user.login', params: { email, pass: password } })
      })
      if (!res.ok) return res.status >= 500 ? 'offline' : 'invalid'
      const data = (await res.json()) as Any
      if (data.error || data.result !== 'OK') return 'invalid'
      await persistSessionCookies(this.ses, 'piazza.com')
      return 'ok'
    } catch {
      return 'offline'
    }
  }

  async loginWithCredentials(email: string, password: string): Promise<string> {
    const cleanEmail = email.trim()
    if (!cleanEmail || !password) throw new Error('Enter your Piazza email and password')
    const status = await this.rpcLogin(cleanEmail, password)
    if (status === 'offline') throw new Error('Network unreachable — check your internet connection.')
    if (status !== 'ok') throw new Error('Piazza sign-in failed — check your email and password.')
    this.store.setSecret(SECRET_CREDS, JSON.stringify({ email: cleanEmail, password }))
    const u = await this.getUserStatus()
    const account = (u?.name as string) || cleanEmail
    const meta = this.store.meta('piazza')
    meta.connected = true
    meta.account = account
    meta.lastError = undefined
    this.store.save()
    return account
  }

  private async rpc<T = Any>(method: string, params: Any = {}): Promise<T> {
    const cookies = await this.ses.cookies.get({ domain: 'piazza.com', name: 'session_id' })
    const csrf = cookies[0]?.value ?? ''
    const aid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const res = await this.ses.fetch(`${BASE}/logic/api?method=${encodeURIComponent(method)}&aid=${aid}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(csrf ? { 'CSRF-Token': csrf } : {})
      },
      body: JSON.stringify({ method, params })
    })
    if (res.status === 401 || res.status === 403) throw new AuthError(`Not signed in (${res.status})`)
    if (!res.ok) throw new Error(`HTTP ${res.status} for Piazza ${method}`)
    const data = (await res.json()) as Any
    if (data.error) {
      if (/not logged in|session|auth/i.test(String(data.error))) {
        throw new AuthError(String(data.error))
      }
      throw new Error(String(data.error))
    }
    return data.result as T
  }

  private async getUserStatus(): Promise<Any | null> {
    try {
      const r = await this.rpc<Any>('user.status', {})
      if (!r || (!r.id && !r.email && !r.name)) return null
      return r
    } catch {
      return null
    }
  }

  private check = async () => (await this.getUserStatus()) !== null

  async connect(): Promise<boolean> {
    const ok = await openSignInWindow({
      partitionId: PARTITION,
      url: `${BASE}/login`,
      title: 'Sign in to Piazza',
      check: this.check,
      parent: this.parent()
    })
    if (ok) {
      await persistSessionCookies(this.ses, 'piazza.com')
      const u = await this.getUserStatus()
      const meta = this.store.meta('piazza')
      meta.connected = true
      meta.account = (u?.name as string) || (u?.email as string) || 'Signed in'
      meta.lastError = undefined
      this.store.save()
    }
    return ok
  }

  async disconnect(): Promise<void> {
    this.store.setSecret(SECRET_CREDS, null)
    await this.ses.clearStorageData()
    const meta = this.store.meta('piazza')
    meta.connected = false
    meta.account = undefined
    this.store.save()
  }

  async sync(prev: SourceData, log: SyncLog): Promise<SourceData> {
    const meta = this.store.meta('piazza')
    const out = emptySourceData()
    if (!this.isConnected()) return out
    const prevById = new Map((prev.piazza ?? []).map((p) => [p.id, p]))

    let user = await this.getUserStatus()
    if (!user) {
      const creds = this.getCreds()
      if (creds) {
        log('Refreshing Piazza session automatically…')
        const st = await this.rpcLogin(creds.email, creds.password)
        if (st === 'ok') user = await this.getUserStatus()
        else if (st === 'offline') {
          log('Offline — keeping cached Piazza posts.')
          return prev
        }
      }
    }
    if (!user) {
      // Check if Piazza is reachable before declaring session expired
      try {
        await this.ses.fetch(`${BASE}/`, { method: 'HEAD' })
      } catch {
        log('Offline — keeping cached Piazza posts.')
        return prev
      }
      log('Session expired, trying to sign in quietly…')
      const renewed = await silentSignIn({ partitionId: PARTITION, url: `${BASE}/login`, check: this.check })
      user = renewed ? await this.getUserStatus() : null
    }
    if (!user) {
      log('Not signed in. Click "Sign in" for Piazza in Settings.')
      throw new AuthError('Piazza sign-in expired. Open Settings and click "Sign in" again.')
    }

    await persistSessionCookies(this.ses, 'piazza.com')
    meta.account = (user.name as string) || (user.email as string) || 'Signed in'
    log(`Signed in as ${meta.account}`)

    const networks: Any[] = Array.isArray(user.networks) ? user.networks : []
    const activeNets = networks.filter((n) => n && n.id && n.status !== 'inactive')
    const netsToSync = (activeNets.length > 0 ? activeNets : networks).slice(0, 12)

    const knownCourses = this.getKnownCourses()
    const seenCourses = new Map<string, Course>()
    let postCount = 0

    await Promise.all(
      netsToSync.map(async (net) => {
      const nid = String(net.id)
      const courseNum = String(net.course_number || net.name || nid)
      const courseTitle = net.course_number && net.name && !String(net.name).includes(String(net.course_number))
        ? `${net.course_number} ${net.name}`
        : courseNum
      let course = makeCourse(courseTitle, `piazza-${nid}`, 'piazza', {
        url: `${BASE}/class/${nid}`
      })
      if (course.id.startsWith('course:piazza-')) {
        const cleanedTokens = `${courseTitle} ${net.name || ''}`
          .replace(/^\s*\d{4}\s+(?:SSE|SHSS|SDSB|MGSHSS|SAHSOL|SOE)\s+/i, ' ')
          .replace(/\b(?:2601|2501|2602|sse|shss|sdsb|mgshss|sahsol|soe|fall|spring|summer|20\d\d|26|27)\b/gi, ' ')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 4)
        const lowerFull = `${courseTitle} ${net.name || ''}`.toLowerCase()
        const matched = knownCourses.find((kc) => {
          if (kc.id.startsWith('course:piazza-')) return false
          const cleanName = kc.name
            .replace(/^\d{4}\s+[A-Za-z]+\s+/i, '')
            .replace(/\([^)]*\)/g, '')
            .trim()
            .toLowerCase()
          if (cleanName.length >= 4 && lowerFull.includes(cleanName)) return true
          const kcWords = cleanName.split(/[^a-z0-9]+/).filter((w) => w.length >= 4)
          return cleanedTokens.some((tok) => kcWords.some((kw) => kw.startsWith(tok) || tok.startsWith(kw)))
        })
        if (matched) {
          course = { ...matched }
        }
      }
      if (!course.id.startsWith('course:piazza-') && knownCourses.some((kc) => kc.id === course.id)) {
        // Already exists in LMS; don't overwrite LMS course metadata, only link Piazza posts to course.id
      } else if (!seenCourses.has(course.id)) {
        seenCourses.set(course.id, course)
      }

      try {
        const feedRes = await this.rpc<Any>('network.get_my_feed', { nid, offset: 0, limit: 40 })
        const feed: Any[] = feedRes?.feed ?? []
        for (const item of feed) {
          const cid = item.nr ?? item.id
          if (!cid) continue
          const tags: string[] = Array.isArray(item.tags) ? item.tags : []
          const isInstr = tags.includes('instructor-note') || item.is_i === true || item.ByInstructor === true
          const pinned = item.pin === 1 || item.pinned === true || tags.includes('pin')
          const rawType = String(item.type ?? 'note').toLowerCase()
          const kind: PiazzaPost['kind'] =
            rawType === 'question' ? 'question' : rawType === 'note' ? 'note' : rawType === 'poll' ? 'poll' : 'other'

          const id = `pz-${nid}-${cid}`
          const cached = prevById.get(id)
          out.piazza.push({
            id,
            courseId: course.id,
            className: course.code,
            subject: stripHtml(item.subject || '(no subject)').slice(0, 240),
            snippet: stripHtml(item.content_snipet || item.content_snippet || item.snippet || '').slice(0, 500),
            body: cached?.body,
            links: cached?.links,
            replies: cached?.replies,
            nid,
            cid: String(cid),
            postedAt: toIso(item.modified ?? item.log?.[0]?.t ?? item.updated) ?? new Date().toISOString(),
            kind,
            instructor: isInstr,
            pinned,
            url: `${BASE}/class/${nid}/post/${cid}`,
            source: 'piazza'
          })
          postCount++
        }
      } catch (err) {
        log(`Class ${course.code}: failed (${(err as Error).message})`)
      }
      })
    )

    out.courses = [...seenCourses.values()]
    log(`Classes: ${out.courses.length}, posts: ${postCount}`)
    return out
  }

  /** Fetch the full Piazza post + Instructor/Student answers + follow-up discussions via content.get. */
  async fetchFullPost(post: PiazzaPost): Promise<InboxDetail> {
    let nid = post.nid
    let cid = post.cid
    if ((!nid || !cid) && post.url) {
      const m = post.url.match(/\/class\/([^/?#]+)\/post\/([^/?#]+)/i) || post.url.match(/\/class\/([^/?#]+)\?cid=([^&#]+)/i)
      if (m) {
        nid = m[1]
        cid = m[2]
      }
    }
    if (!nid || !cid) {
      return { body: post.body || post.snippet, links: post.links ?? extractLinks(post.snippet) }
    }

    const res = await this.rpc<Any>('content.get', { cid, nid })
    const hist = Array.isArray(res?.history) ? res.history[0] : null
    const rawHtml = String(hist?.content ?? res?.content ?? '')
    const body = rawHtml ? stripHtml(rawHtml) : post.snippet
    const links = extractLinks(rawHtml || body)

    const replies: InboxReply[] = []
    const children: Any[] = Array.isArray(res?.children) ? res.children : []
    for (const ch of children) {
      const chType = String(ch.type ?? '')
      if (chType === 'i_answer' || chType === 's_answer') {
        const chHist = Array.isArray(ch.history) ? ch.history[0] : null
        const chHtml = String(chHist?.content ?? ch.subject ?? '')
        const chBody = stripHtml(chHtml)
        if (chBody) {
          replies.push({
            author: chType === 'i_answer' ? 'Instructor Answer' : 'Student Answer',
            role: chType === 'i_answer' ? 'Instructor' : 'Student',
            body: chBody,
            postedAt: toIso(ch.updated ?? ch.created),
            links: extractLinks(chHtml)
          })
        }
      } else if (chType === 'followup') {
        const fHtml = String(ch.subject ?? '')
        const fBody = stripHtml(fHtml)
        if (fBody) {
          replies.push({
            author: 'Follow-up discussion',
            body: fBody,
            postedAt: toIso(ch.created),
            links: extractLinks(fHtml)
          })
        }
        const feedbacks: Any[] = Array.isArray(ch.children) ? ch.children : []
        for (const fb of feedbacks) {
          const fbHtml = String(fb.subject ?? '')
          const fbBody = stripHtml(fbHtml)
          if (fbBody) {
            replies.push({
              author: 'Reply',
              body: fbBody,
              postedAt: toIso(fb.created),
              links: extractLinks(fbHtml)
            })
          }
        }
      }
    }

    return { body: body || post.snippet, links, replies }
  }
}
