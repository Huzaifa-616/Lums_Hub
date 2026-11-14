import type {
  AppState,
  DeadlineItem,
  NewTodo,
  SourceData,
  SourceId,
  SourceStatus
} from '../shared/types'
import { emptySourceData, Store } from './store'
import { generateSampleData } from './sources/sample'

/**
 * A data source (LMS, Outlook, Slack, Zambeel...). Each one returns a full
 * snapshot of what it knows; the hub replaces that source's previous snapshot.
 * Real sources are added in later phases.
 */
export interface DataSource {
  id: SourceId
  label: string
  isConnected(): boolean
  sync(): Promise<SourceData>
}

/** Sources that are planned but not built yet (shown in Settings). */
const PLANNED: { id: SourceId; label: string; phase: number }[] = [
  { id: 'lms', label: 'LMS', phase: 2 },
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

  /** Build the merged state the UI sees. */
  getState(): AppState {
    const s = this.store.state
    const merged = emptySourceData()
    for (const id of Object.keys(s.data) as SourceId[]) {
      const d = this.store.getSourceData(id)
      merged.courses.push(...d.courses)
      merged.items.push(...d.items)
      merged.grades.push(...d.grades)
      merged.sessions.push(...d.sessions)
      merged.announcements.push(...d.announcements)
      merged.emails.push(...d.emails)
      merged.slack.push(...d.slack)
      merged.events.push(...d.events)
    }

    const sources: SourceStatus[] = PLANNED.map((p) => {
      const real = this.sources.find((x) => x.id === p.id)
      const meta = s.meta[p.id] ?? {}
      return {
        id: p.id,
        label: p.label,
        connected: real ? real.isConnected() : false,
        lastSync: meta.lastSync,
        lastError: meta.lastError,
        comingInPhase: real ? undefined : p.phase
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
        const meta = (this.store.state.meta[src.id] ??= {})
        try {
          const data = await src.sync()
          this.store.setSourceData(src.id, data)
          meta.lastSync = new Date().toISOString()
          meta.lastError = undefined
        } catch (err) {
          meta.lastError = err instanceof Error ? err.message : String(err)
          console.error(`[sync] ${src.id} failed:`, err)
        }
      }
      this.store.save()
    })().finally(() => {
      this.syncing = null
    })
    return this.syncing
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
    // Forget per-item flags that belonged to sample items
    const u = this.store.state.user
    for (const key of Object.keys(u.done)) if (key.startsWith('s-')) delete u.done[key]
    for (const key of Object.keys(u.read)) if (key.startsWith('s-')) delete u.read[key]
    for (const key of Object.keys(u.notified)) if (key.startsWith('s-')) delete u.notified[key]
    this.store.save()
  }
}
