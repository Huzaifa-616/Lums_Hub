import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Settings, SourceData, SourceId, UserState } from '../shared/types'

export interface SourceMeta {
  connected?: boolean
  account?: string
  lastSync?: string
  lastError?: string
  log?: string[]
}

export interface PersistedState {
  version: 1
  settings: Settings
  user: UserState
  data: Partial<Record<SourceId, SourceData>>
  meta: Partial<Record<SourceId, SourceMeta>>
  /** Values encrypted with Windows' per-user encryption (DPAPI), base64. */
  secrets: Record<string, string>
  usingSampleData: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  userName: '',
  theme: 'light',
  syncIntervalMin: 15,
  notifyHoursBefore: [24, 3],
  notificationsEnabled: true,
  minimizeToTray: true
}

export function emptySourceData(): SourceData {
  return {
    courses: [],
    items: [],
    grades: [],
    sessions: [],
    announcements: [],
    emails: [],
    slack: [],
    piazza: [],
    events: []
  }
}

function defaultState(): PersistedState {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    user: { done: {}, read: {}, notified: {} },
    data: {},
    meta: {},
    secrets: {},
    usingSampleData: false
  }
}

/**
 * Tiny JSON-file store kept in the app's private data folder
 * (%APPDATA%/LUMS Hub/hub-data.json). All data stays on this computer.
 */
export class Store {
  private file: string
  state: PersistedState
  isFirstRun = false

  constructor() {
    const dir = app.getPath('userData')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    this.file = join(dir, 'hub-data.json')
    this.state = this.load()
  }

  private load(): PersistedState {
    if (!existsSync(this.file)) {
      this.isFirstRun = true
      return defaultState()
    }
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as Partial<PersistedState>
      const base = defaultState()
      return {
        ...base,
        ...raw,
        settings: { ...base.settings, ...(raw.settings ?? {}) },
        user: { ...base.user, ...(raw.user ?? {}) },
        data: raw.data ?? {},
        meta: raw.meta ?? {},
        secrets: raw.secrets ?? {}
      }
    } catch (err) {
      console.error('Could not read data file, starting fresh', err)
      this.isFirstRun = true
      return defaultState()
    }
  }

  save(): void {
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8')
    renameSync(tmp, this.file)
  }

  getSourceData(id: SourceId): SourceData {
    return { ...emptySourceData(), ...(this.state.data[id] ?? {}) }
  }

  setSourceData(id: SourceId, data: SourceData): void {
    this.state.data[id] = data
  }

  meta(id: SourceId): SourceMeta {
    return (this.state.meta[id] ??= {})
  }

  setSecret(key: string, value: string | null): void {
    if (!value) {
      delete this.state.secrets[key]
      return
    }
    if (safeStorage.isEncryptionAvailable()) {
      this.state.secrets[key] = 'enc:' + safeStorage.encryptString(value).toString('base64')
    } else {
      this.state.secrets[key] = 'raw:' + Buffer.from(value, 'utf-8').toString('base64')
    }
  }

  getSecret(key: string): string | null {
    const v = this.state.secrets[key]
    if (!v) return null
    try {
      if (v.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(v.slice(4), 'base64'))
      if (v.startsWith('raw:')) return Buffer.from(v.slice(4), 'base64').toString('utf-8')
    } catch (err) {
      console.error('Could not decrypt secret', key, err)
    }
    return null
  }
}
