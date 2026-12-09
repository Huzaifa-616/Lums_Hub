// Shared data model used by both the Electron main process and the React UI.

export type SourceId = 'lms' | 'piazza' | 'zambeel' | 'outlook' | 'slack' | 'manual'

export interface Course {
  id: string
  code: string // e.g. "CS 100"
  name: string // e.g. "Computational Problem Solving"
  instructor?: string
  credits?: number // e.g. 3 or 4 credit hours from Zambeel
  section?: string // e.g. "S2"
  term?: string // e.g. "Fall Semester 2026-27" or "Spring Semester 2026-27"
  isFutureTerm?: boolean // True when pre-enrolled for an upcoming semester not yet started
  officialGrade?: string // Official Zambeel letter grade e.g. "A", "A-", "B+"
  zambeelStanding?: number // Current Overall Grade % from Zambeel Gradebook e.g. 79.1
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
  previousDue?: string // Set when an instructor extends or shifts a deadline
  dueChangedAt?: string // ISO timestamp when the shift was detected
  isReference?: boolean // True for non-graded info (office hours, venues, optional notes)
  source: SourceId
  url?: string
  description?: string
  links?: InboxLink[] // Hyperlinks & attached files extracted from instructions/post
  submitted?: boolean // reported by the source (e.g. LMS submission status)
  autoDetected?: string // e.g. "Announcement", "Piazza", "Slack", "Mail"
}

export interface Grade {
  id: string
  courseId: string
  title: string
  score: number | null
  max: number
  letterGrade?: string // e.g. "A-", "B+" when posted as a letter grade on Zambeel
  weight?: number // percent of final grade
  classAverage?: number // Mean score on the same `max` scale
  stdDev?: number // Standard deviation (SD) on the same `max` scale
  median?: number // Class median score on the same `max` scale
  statsFromChart?: boolean // true when Mean/SD were estimated from Sakai's Grade Distribution histogram
  totalGraded?: number // Total students graded in Sakai Grade Distribution chart
  topPercent?: number // Tied-midpoint rank percentage from top (e.g. 12 => "Top 12%")
  strictlyAboveCount?: number // Number of students in strictly higher percentage brackets
  sameBracketCount?: number // Number of students in the student's own percentage bracket
  bracketLabel?: string // e.g. "90-100"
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
  startDate?: string // "YYYY-MM-DD" inclusive first day of classes for this slot
  endDate?: string // "YYYY-MM-DD" inclusive last day of classes for this slot
  term?: string // e.g. "Fall Semester 2026-27", "Spring Semester 2026-27"
  location?: string
  kind?: 'lecture' | 'lab' | 'recitation' | 'tutorial'
}

export interface Announcement {
  id: string
  courseId?: string
  title: string
  body: string
  links?: InboxLink[]
  author?: string
  postedAt: string
  source: SourceId
  url?: string
}

export interface InboxLink {
  label: string
  url: string
}

export interface InboxReply {
  author: string
  role?: string
  body: string
  postedAt?: string
  links?: InboxLink[]
}

export interface InboxDetail {
  body: string
  bodyHtml?: string
  links?: InboxLink[]
  replies?: InboxReply[]
}

export type EmailTier = 'academic' | 'society' | 'campus' | 'muted'

export interface Email {
  id: string
  from: string
  fromName: string
  subject: string
  preview: string
  body?: string
  bodyHtml?: string
  links?: InboxLink[]
  convId?: string
  receivedAt: string
  important: boolean
  tier?: EmailTier
  societyTag?: string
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
  links?: InboxLink[]
  replies?: InboxReply[]
  teamId?: string
  channelId?: string
  ts?: string
  replyCount?: number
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
  body?: string
  links?: InboxLink[]
  replies?: InboxReply[]
  nid?: string
  cid?: string
  postedAt: string
  kind: 'question' | 'note' | 'poll' | 'other'
  instructor: boolean // posted / endorsed as an instructor note
  pinned: boolean
  url?: string
  source: SourceId
}

export interface CourseResource {
  id: string
  courseId: string
  title: string
  folder: string // e.g. "Lectures", "Labs / Week 2", or "" for root
  url: string
  mimeType?: string
  size?: number // bytes
  updatedAt?: string // ISO string
  source: SourceId
}

export interface ZambeelSummary {
  termName?: string
  termGpa?: number
  cgpa?: number
  totalCredits?: number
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
  resources: CourseResource[]
  zambeelSummary?: ZambeelSummary
}

export type ThemeMode = 'dark' | 'midnight' | 'forest' | 'light' | 'sand' | 'system'

export interface Settings {
  userName: string
  theme: ThemeMode
  syncIntervalMin: number
  notifyHoursBefore: number[] // e.g. [24, 3]
  notificationsEnabled: boolean
  minimizeToTray: boolean
  launchAtLogin?: boolean
  mobileAutoSyncOnOpen?: boolean
  mobileBackgroundSync?: boolean
  uiZoom?: number // Desktop UI zoom percentage (70..160, default 100)
  pinnedSocieties?: string[] // e.g. ["SPADES", "LES"]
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
}

export interface ProseReviewPatch {
  title?: string
  due?: string
}

export interface GradeStatOverride {
  mean?: number
  sd?: number
  median?: number
}

/** Per-user state that is never overwritten by syncs. */
export interface UserState {
  done: Record<string, string> // itemId -> ISO time marked done
  read: Record<string, true> // announcement/email/slack/grade ids that were seen
  notified: Record<string, true> // `${itemId}:${hours}` keys already notified
  dismissedProse?: Record<string, true> // auto-detected itemIds permanently dismissed by user
  confirmedProse?: Record<string, ProseReviewPatch> // auto-detected itemIds confirmed / edited by user
  gradeStats?: Record<string, GradeStatOverride> // manual or overridden Mean/SD per gradeId
}

export interface AppState extends SourceData {
  settings: Settings
  user: UserState
  sources: SourceStatus[]
}

export const SOURCE_LABELS: Record<SourceId, string> = {
  lms: 'LMS',
  piazza: 'Piazza',
  zambeel: 'Zambeel',
  outlook: 'Outlook',
  slack: 'Slack',
  manual: 'My to-dos'
}

export interface NewTodo {
  title: string
  due: string
  courseId?: string
  type?: ItemType
  description?: string
}

import type { UpdateInfo } from './updater'

/** API exposed to the UI through the preload script (window.hub). */
export interface HubApi {
  getState(): Promise<AppState>
  syncNow(): Promise<AppState>
  setDone(itemId: string, done: boolean): Promise<AppState>
  markRead(ids: string[]): Promise<AppState>
  addTodo(todo: NewTodo): Promise<AppState>
  deleteTodo(id: string): Promise<AppState>
  updateSettings(patch: Partial<Settings>): Promise<AppState>
  openExternal(url: string): Promise<void>
  connect(id: SourceId): Promise<AppState>
  loginLmsWithCredentials(username: string, password: string): Promise<AppState>
  loginZambeelWithCredentials(username: string, password: string): Promise<AppState>
  loginPiazzaWithCredentials(email: string, password: string): Promise<AppState>
  reviewProseItem(itemId: string, action: 'confirm' | 'dismiss' | 'edit', patch?: ProseReviewPatch): Promise<AppState>
  setGradeStats(gradeId: string, stats: GradeStatOverride | null): Promise<AppState>
  disconnect(id: SourceId): Promise<AppState>
  addClassSessions(sessions: Omit<ClassSession, 'id'>[]): Promise<AppState>
  deleteClassSession(sessionId: string): Promise<AppState>
  openResource(resource: CourseResource): Promise<string>
  downloadResource(resource: CourseResource): Promise<string | null>
  getInboxDetail(kind: 'email' | 'piazza' | 'slack', id: string): Promise<InboxDetail>
  syncToUsbPhone(cleanOnly?: boolean): Promise<{ ok: boolean; message: string }>
  checkForUpdates(silent?: boolean): Promise<UpdateInfo>
  installUpdate(info: UpdateInfo): Promise<{ ok: boolean; message: string }>
  onUpdateProgress(cb: (progress: { percent: number; stage: string }) => void): () => void
  onStateChanged(cb: (state: AppState) => void): () => void
}
