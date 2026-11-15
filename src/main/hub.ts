import type {
  AppState,
  Course,
  DeadlineItem,
  NewTodo,
  SourceData,
  SourceId,
  SourceStatus
} from '../shared/types'
import { emptySourceData, Store } from './store'
import { generateSampleData } from './sources/sample'

export type SyncLog = (msg: string) => void

/**
 * A data source (LMS, Piazza, Outlook, Slack, Zambeel...). Each one returns a full
 * snapshot of what it knows; the hub replaces that source's previous snapshot.
 */
export interface DataSource {
  id: SourceId
  label: string
  isConnected(): boolean
  connect?(): Promise<boolean>
  loginWithCredentials?(username: string, password: string): Promise<string>
  disconnect?(): Promise<void>
  hasCalendarLink?(): boolean
  setCalendarLink?(url: string): void
  sync(prev: SourceData, log: SyncLog): Promise<SourceData>
}

const PLANNED: { id: SourceId; label: string; phase: number }[] = [
  { id: 'lms', label: 'LMS', phase: 2 },
  { id: 'piazza', label: 'Piazza', phase: 2 },
  { id: 'outlook', label: 'Outlook', phase: 3 },
  { id: 'slack', label: 'Slack', phase: 4 },
  { id: 'zambeel', label: 'Zambeel', phase: 5 }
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

    for (const id of Object.keys(s.data) as SourceId[]) {
      const d = this.store.getSourceData(id)
      for (const c of d.courses) {
        const prev = courseById.get(c.id)
        if (!prev) {
          courseById.set(c.id, { ...c })
        } else {
          // Prefer LMS metadata over Piazza when both share a courseId
          if (c.source === 'lms') {
            courseById.set(c.id, { ...prev, ...c, instructor: c.instructor ?? prev.instructor })
          } else {
            if (!prev.instructor && c.instructor) prev.instructor = c.instructor
            if (!prev.url && c.url) prev.url = c.url
          }
        }
      }
      merged.items.push(...d.items)
      merged.grades.push(...d.grades)
      merged.sessions.push(...d.sessions)
      merged.announcements.push(...d.announcements)
      merged.emails.push(...d.emails)
      merged.slack.push(...d.slack)
      merged.piazza.push(...(d.piazza ?? []))
      merged.events.push(...d.events)
    }
    merged.courses = [...courseById.values()]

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
        log: meta.log,
        comingInPhase: real ? undefined : p.phase,
        hasCalendarLink: real?.hasCalendarLink?.()
      }
    })

    return {
      ...merged,
      settings: s.settings,
      user: s.user,
      sources,
      usingSampleData: s.usingSampleData
    }
  }

  /** Pull fresh data from every connected source. */
  async syncAll(): Promise<void> {
    if (this.syncing) return this.syncing
    this.syncing = (async () => {
      for (const src of this.sources) {
        if (!src.isConnected()) continue
        await this.syncSource(src)
      }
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
      this.store.setSourceData(src.id, data)
      meta.lastSync = new Date().toISOString()
      meta.lastError = undefined
      meta.log = logs
    } catch (err) {
      meta.lastError = err instanceof Error ? err.message : String(err)
      meta.log = logs
      console.error(`[sync] ${src.id} failed:`, err)
    }
  }

  async connect(id: SourceId): Promise<boolean> {
    const src = this.getSource(id)
    if (!src?.connect) return false
    const ok = await src.connect()
    if (ok) {
      await this.syncSource(src)
      this.autoRemoveSampleIfRealCourses()
      this.store.save()
    }
    return ok
  }

  async loginLmsWithCredentials(username: string, password: string): Promise<void> {
    const src = this.getSource('lms')
    if (!src?.loginWithCredentials) throw new Error('LMS login not supported')
    await src.loginWithCredentials(username, password)
    await this.syncSource(src)
    this.autoRemoveSampleIfRealCourses()
    this.store.save()
  }

  private autoRemoveSampleIfRealCourses(): void {
    if (!this.store.state.usingSampleData) return
    const lmsCourses = this.store.state.data.lms?.courses?.length ?? 0
    const piazzaCourses = this.store.state.data.piazza?.courses?.length ?? 0
    if (lmsCourses + piazzaCourses > 0) {
      this.clearSampleData()
    }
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

  async setLmsCalendarLink(url: string): Promise<void> {
    const src = this.getSource('lms')
    if (!src?.setCalendarLink) return
    src.setCalendarLink(url)
    if (src.isConnected()) {
      await this.syncSource(src)
    } else if (!url.trim()) {
      delete this.store.state.data.lms
    }
    this.store.save()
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

  loadSampleData(): void {
    this.store.setSourceData('sample', generateSampleData())
    this.store.state.usingSampleData = true
    this.store.save()
  }

  clearSampleData(): void {
    delete this.store.state.data.sample
    this.store.state.usingSampleData = false
    const u = this.store.state.user
    for (const key of Object.keys(u.done)) if (key.startsWith('s-')) delete u.done[key]
    for (const key of Object.keys(u.read)) if (key.startsWith('s-')) delete u.read[key]
    for (const key of Object.keys(u.notified)) if (key.startsWith('s-')) delete u.notified[key]
    this.store.save()
  }
}
