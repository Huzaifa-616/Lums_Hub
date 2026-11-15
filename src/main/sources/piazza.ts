import type { BrowserWindow } from 'electron'
import type { Course, PiazzaPost, SourceData } from '../../shared/types'
import type { Store } from '../store'
import { emptySourceData } from '../store'
import type { DataSource, SyncLog } from '../hub'
import {
  AuthError,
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

type Any = Record<string, any>

export class PiazzaSource implements DataSource {
  id = 'piazza' as const
  label = 'Piazza'

  constructor(
    private store: Store,
    private parent: () => BrowserWindow | null
  ) {}

  private get ses() {
    return partition(PARTITION)
  }

  isConnected(): boolean {
    return !!this.store.meta('piazza').connected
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
    await this.ses.clearStorageData()
    const meta = this.store.meta('piazza')
    meta.connected = false
    meta.account = undefined
    this.store.save()
  }

  async sync(_prev: SourceData, log: SyncLog): Promise<SourceData> {
    const meta = this.store.meta('piazza')
    const out = emptySourceData()
    if (!meta.connected) return out

    let user = await this.getUserStatus()
    if (!user) {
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

    const seenCourses = new Map<string, Course>()
    let postCount = 0

    for (const net of netsToSync) {
      const nid = String(net.id)
      const courseNum = String(net.course_number || net.name || nid)
      const courseTitle = net.course_number && net.name && !String(net.name).includes(String(net.course_number))
        ? `${net.course_number} ${net.name}`
        : courseNum
      const course = makeCourse(courseTitle, `piazza-${nid}`, 'piazza', {
        url: `${BASE}/class/${nid}`
      })
      if (!seenCourses.has(course.id)) seenCourses.set(course.id, course)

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

          out.piazza.push({
            id: `pz-${nid}-${cid}`,
            courseId: course.id,
            className: course.code,
            subject: stripHtml(item.subject || '(no subject)').slice(0, 240),
            snippet: stripHtml(item.content_snipet || item.content_snippet || item.snippet || '').slice(0, 500),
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
    }

    out.courses = [...seenCourses.values()]
    log(`Classes: ${out.courses.length}, posts: ${postCount}`)
    return out
  }
}
