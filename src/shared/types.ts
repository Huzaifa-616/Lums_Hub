// Shared data model used by both the Electron main process and the React UI.

export type SourceId = 'lms' | 'piazza' | 'zambeel' | 'outlook' | 'slack' | 'manual' | 'sample'

export interface Course {
  id: string
  code: string // e.g. "CS 100"
  name: string // e.g. "Computational Problem Solving"
  instructor?: string
  color: string // hex colour used across the UI
  source: SourceId
  url?: string
}

export type ItemType = 'assignment' | 'quiz' | 'exam' | 'project' | 'lab' | 'todo' | 'other'

/** Anything with a due date: assignments, quizzes, exams, personal to-dos. */
export interface DeadlineItem {
  id: string
  courseId?: string
  title: string
  type: ItemType
  due: string // ISO date-time
  source: SourceId
  url?: string
  description?: string
  submitted?: boolean // reported by the source (e.g. LMS submission status)
}

export interface Grade {
  id: string
  courseId: string
  title: string
  score: number | null
  max: number
  weight?: number // percent of final grade
  classAverage?: number
  releasedAt: string
  source: SourceId
  url?: string
}

export interface ClassSession {
  id: string
  courseId: string
  day: number // 0 = Sunday ... 6 = Saturday
  start: string // "HH:MM"
  end: string // "HH:MM"
  location?: string
  kind?: 'lecture' | 'lab' | 'recitation' | 'tutorial'
}

export interface Announcement {
  id: string
  courseId?: string
  title: string
  body: string
  author?: string
  postedAt: string
  source: SourceId
  url?: string
}

export interface Email {
  id: string
  from: string
  fromName: string
  subject: string
  preview: string
  receivedAt: string
  important: boolean
  courseId?: string
  url?: string
  source: SourceId
}

export interface SlackMessage {
  id: string
  workspace: string
  channel: string
  author: string
  text: string
  postedAt: string
  mention: boolean
  courseId?: string
  url?: string
  source: SourceId
}

export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string
  location?: string
  courseId?: string
  source: SourceId
  url?: string
}

export interface PiazzaPost {
  id: string
  courseId?: string
  className: string // Piazza class name, e.g. "CS 100"
  subject: string
  snippet: string
  postedAt: string
  kind: 'question' | 'note' | 'poll' | 'other'
  instructor: boolean // posted / endorsed as an instructor note
  pinned: boolean
  url?: string
  source: SourceId
}

/** Everything a single source can provide on a sync. */
export interface SourceData {
  courses: Course[]
  items: DeadlineItem[]
  grades: Grade[]
  sessions: ClassSession[]
  announcements: Announcement[]
  emails: Email[]
  slack: SlackMessage[]
  piazza: PiazzaPost[]
  events: CalendarEvent[]
}

export type ThemeMode = 'dark' | 'light' | 'system'

export interface Settings {
  userName: string
  theme: ThemeMode
  syncIntervalMin: number
  notifyHoursBefore: number[] // e.g. [24, 3]
  notificationsEnabled: boolean
  minimizeToTray: boolean
}

export interface SourceStatus {
  id: SourceId
  label: string
  connected: boolean
  canConnect: boolean // has a working sign-in in this version
  account?: string // e.g. the name you're signed in as
  lastSync?: string
  lastError?: string
  log?: string[] // details from the last sync, for troubleshooting
  comingInPhase?: number
  hasCalendarLink?: boolean // LMS only: backup iCal link saved
}

/** Per-user state that is never overwritten by syncs. */
export interface UserState {
  done: Record<string, string> // itemId -> ISO time marked done
  read: Record<string, true> // announcement/email/slack/grade ids that were seen
  notified: Record<string, true> // `${itemId}:${hours}` keys already notified
}

export interface AppState extends SourceData {
  settings: Settings
  user: UserState
  sources: SourceStatus[]
  usingSampleData: boolean
}

export const SOURCE_LABELS: Record<SourceId, string> = {
  lms: 'LMS',
  piazza: 'Piazza',
  zambeel: 'Zambeel',
  outlook: 'Outlook',
  slack: 'Slack',
  manual: 'My to-dos',
  sample: 'Sample'
}

export interface NewTodo {
  title: string
  due: string
  courseId?: string
  type?: ItemType
  description?: string
}

/** API exposed to the UI through the preload script (window.hub). */
export interface HubApi {
  getState(): Promise<AppState>
  syncNow(): Promise<AppState>
  setDone(itemId: string, done: boolean): Promise<AppState>
  markRead(ids: string[]): Promise<AppState>
  addTodo(todo: NewTodo): Promise<AppState>
  deleteTodo(id: string): Promise<AppState>
  updateSettings(patch: Partial<Settings>): Promise<AppState>
  clearSampleData(): Promise<AppState>
  loadSampleData(): Promise<AppState>
  openExternal(url: string): Promise<void>
  testNotification(): Promise<void>
  connect(id: SourceId): Promise<AppState>
  loginLmsWithCredentials(username: string, password: string): Promise<AppState>
  disconnect(id: SourceId): Promise<AppState>
  setLmsCalendarLink(url: string): Promise<AppState>
  onStateChanged(cb: (state: AppState) => void): () => void
}
