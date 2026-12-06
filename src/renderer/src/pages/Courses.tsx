import { useMemo, useState } from 'react'
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Clock,
  ExternalLink,
  Folder,
  FolderOpen,
  GraduationCap,
  MapPin,
  Megaphone,
  Plus,
  Search
} from 'lucide-react'
import { computeZScore, courseRelativeZ } from '@shared/gradeStats'
import { addDaysYmd, formatLocalYmd } from '@shared/zambeelParser'
import { useHub } from '@/store'
import { Button, Card, Chip, EmptyState, PageHeader, SectionHeader, UnreadDot } from '@/components/ui'
import { StudyTabs } from '@/components/Sidebar'
import { DeadlineRow } from '@/components/DeadlineRow'
import { AddTodoDialog } from '@/components/AddTodoDialog'
import { TimetableDialog } from '@/components/TimetableDialog'
import { fmtBracketSummary, fmtZ, GradeStatsEditor, topTone, zTone } from '@/pages/Grades'
import { ResourceRow } from '@/pages/Resources'
import { cn, courseStanding, dueLabel, feedTime, fmtClock, isItemDone, letterTone, pct } from '@/lib/utils'

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function CoursesPage() {
  const { state, navigate } = useHub()
  const activeCourses = state.courses.filter((c) => !c.isFutureTerm)
  const futureCourses = state.courses.filter((c) => c.isFutureTerm)
  const totalCredits = activeCourses.reduce((acc, c) => acc + (c.credits ?? 0), 0)
  const futureCredits = futureCourses.reduce((acc, c) => acc + (c.credits ?? 0), 0)

  return (
    <>
      <StudyTabs />
      <PageHeader
        title="Courses"
        subtitle={`${activeCourses.length} active this semester${totalCredits > 0 ? ` · ${totalCredits} credit hrs` : ''}`}
      />
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
        {activeCourses.map((c) => {
          const items = state.items
            .filter((i) => i.courseId === c.id && !i.isReference && !isItemDone(i, state))
            .sort((a, b) => a.due.localeCompare(b.due))
          const next = items.find((i) => new Date(i.due).getTime() > Date.now())
          const cGrades = state.grades.filter((g) => g.courseId === c.id)
          const standing = courseStanding(cGrades, c.zambeelStanding)
          const relZ = courseRelativeZ(cGrades)
          const resCount = (state.resources ?? []).filter((r) => r.courseId === c.id).length
          const unread =
            state.announcements.filter((a) => a.courseId === c.id && !state.user.read[a.id]).length +
            state.emails.filter((e) => e.courseId === c.id && !state.user.read[e.id]).length +
            state.slack.filter((s) => s.courseId === c.id && !state.user.read[s.id]).length +
            (state.piazza ?? []).filter((p) => p.courseId === c.id && !state.user.read[p.id]).length
          const activeCutoffYmd = addDaysYmd(formatLocalYmd(new Date()), 10)
          const days = Array.from(
            new Set(
              state.sessions
                .filter((s) => s.courseId === c.id && (!s.startDate || s.startDate <= activeCutoffYmd))
                .map((s) => DAY[s.day])
            )
          )

          return (
            <Card key={c.id} onClick={() => navigate(`/courses/${c.id}`)} className="p-4 sm:p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                    <span className="text-xs font-semibold tracking-tight text-fg">{c.code}</span>
                    {c.credits ? (
                      <span className="text-[11px] text-muted tabular-nums">· {c.credits} cr</span>
                    ) : null}
                    {c.source === 'zambeel' && (
                      <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">Zambeel</span>
                    )}
                    {unread > 0 && (
                      <span className="rounded-md bg-panel-2 px-1.5 py-0.5 text-[10px] font-semibold text-link">
                        {unread} new
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 line-clamp-2 text-[15px] leading-snug font-semibold text-fg">{c.name}</div>
                  {(c.instructor || c.section) && (
                    <div className="mt-0.5 truncate text-xs text-muted">
                      {[c.instructor, c.section ? `Sec ${c.section}` : null].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
                {(c.officialGrade || standing.percent !== null) && (
                  <div className="shrink-0 text-right">
                    {c.officialGrade ? (
                      <>
                        <div className={cn('text-lg leading-none font-bold', letterTone(c.officialGrade))}>
                          {c.officialGrade}
                        </div>
                        <div className="mt-1 text-[10px] text-muted">
                          {standing.percent !== null ? `${standing.percent.toFixed(0)}%` : 'Zambeel'}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-lg leading-none font-semibold text-fg tabular-nums">
                          {standing.percent!.toFixed(0)}%
                        </div>
                        <div className="mt-1 text-[10px] text-muted tabular-nums">
                          {relZ.z !== null ? fmtZ(relZ.z) : 'grade'}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-4 space-y-2 border-t border-line pt-3 text-xs text-muted">
                <div className="flex items-center gap-1.5 truncate">
                  <Clock size={12} className="shrink-0" />
                  {next ? (
                    <span className="truncate">
                      <span className="font-medium text-fg">{next.title}</span> · {dueLabel(next.due)}
                    </span>
                  ) : (
                    <span>Nothing due soon</span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span>{days.join(' · ') || 'No schedule'}</span>
                  <span className="tabular-nums">
                    {resCount > 0 ? `${resCount} files · ` : ''}
                    {items.length} open
                  </span>
                </div>
              </div>
            </Card>
          )
        })}
      </div>

      {futureCourses.length > 0 && (
        <div className="mt-6 space-y-3">
          <SectionHeader
            title={futureCourses[0].term ? `Enrolled for ${futureCourses[0].term}` : 'Next Semester'}
            count={futureCourses.length}
            action={futureCredits > 0 ? <span className="text-xs text-muted tabular-nums">{futureCredits} cr</span> : undefined}
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {futureCourses.map((c) => {
              const futureDays = Array.from(new Set(state.sessions.filter((s) => s.courseId === c.id).map((s) => DAY[s.day])))
              return (
                <Card key={c.id} onClick={() => navigate(`/courses/${c.id}`)} className="p-4">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                    <span className="text-xs font-semibold text-fg">{c.code}</span>
                    {c.credits ? <span className="text-[11px] text-muted tabular-nums">· {c.credits} cr</span> : null}
                    <span className="ml-auto rounded bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">
                      Upcoming
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-1 text-sm font-semibold text-fg">{c.name}</div>
                  <div className="mt-1.5 truncate text-xs text-muted">
                    {[c.instructor, c.section ? `Sec ${c.section}` : null, futureDays.join(' · ') || null]
                      .filter(Boolean)
                      .join(' · ') || 'Pre-enrolled on Zambeel'}
                  </div>
                </Card>
              )
            })}
          </div>
        </div>
      )}

      {state.courses.length === 0 && (
        <Card>
          <EmptyState icon={<BookOpen size={18} />} title="No courses synced yet" hint="Connect LUMS LMS or Zambeel to load your courses." />
        </Card>
      )}
    </>
  )
}

type CourseTab = 'overview' | 'files' | 'grades' | 'updates'

interface CourseUpdateEntry {
  id: string
  kind: 'announcement' | 'piazza' | 'slack' | 'email'
  title: string
  body: string
  meta: string
  postedAt: string
  url?: string
}

export function CourseDetailPage({ id }: { id: string }) {
  const { state, course, navigate, markRead } = useHub()
  const [tab, setTab] = useState<CourseTab>('overview')
  const [adding, setAdding] = useState(false)
  const [editingSchedule, setEditingSchedule] = useState(false)
  const [resFolder, setResFolder] = useState<string>('all')
  const [resQuery, setResQuery] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editingGradeId, setEditingGradeId] = useState<string | null>(null)

  const c = course(id)
  if (!c) {
    return (
      <Card>
        <EmptyState icon={<BookOpen size={18} />} title="Course not found" />
      </Card>
    )
  }

  const items = state.items.filter((i) => i.courseId === id)
  const open = items.filter((i) => !i.isReference && !isItemDone(i, state)).sort((a, b) => a.due.localeCompare(b.due))
  const refItems = items.filter((i) => i.isReference && !isItemDone(i, state)).sort((a, b) => a.due.localeCompare(b.due))
  const done = items.filter((i) => !i.isReference && isItemDone(i, state)).sort((a, b) => b.due.localeCompare(a.due))
  const grades = state.grades.filter((g) => g.courseId === id).sort((a, b) => b.releasedAt.localeCompare(a.releasedAt))
  const standing = courseStanding(grades, c.zambeelStanding)
  const relZ = courseRelativeZ(grades)
  const sessions = state.sessions.filter((s) => s.courseId === id).sort((a, b) => a.day - b.day || a.start.localeCompare(b.start))
  const courseResources = (state.resources ?? []).filter((r) => r.courseId === id)

  const resourceFolders = useMemo(() => {
    const s = new Set<string>()
    for (const r of courseResources) {
      const top = r.folder ? r.folder.split('/')[0].trim() : 'General'
      if (top) s.add(top)
    }
    return Array.from(s).sort()
  }, [courseResources])

  const filteredResources = useMemo(() => {
    const q = resQuery.trim().toLowerCase()
    return courseResources
      .filter((r) => {
        if (resFolder !== 'all') {
          const top = r.folder ? r.folder.split('/')[0].trim() : 'General'
          if (top !== resFolder) return false
        }
        if (q && !`${r.title} ${r.folder}`.toLowerCase().includes(q)) return false
        return true
      })
      .sort((a, b) => a.folder.localeCompare(b.folder) || a.title.localeCompare(b.title))
  }, [courseResources, resFolder, resQuery])

  const allUpdates = useMemo<CourseUpdateEntry[]>(() => {
    const announcements = state.announcements.filter((a) => a.courseId === id)
    const piazza = (state.piazza ?? []).filter((p) => p.courseId === id)
    const slack = state.slack.filter((s) => s.courseId === id)
    const emails = state.emails.filter((e) => e.courseId === id)

    return [
      ...announcements.map((a) => ({
        id: a.id,
        kind: 'announcement' as const,
        title: a.title,
        body: a.body,
        meta: a.author ? `Announcement · ${a.author}` : 'Announcement',
        postedAt: a.postedAt,
        url: a.url
      })),
      ...piazza.map((p) => ({
        id: p.id,
        kind: 'piazza' as const,
        title: p.subject,
        body: p.snippet,
        meta: `Piazza · ${p.instructor ? 'Instructor' : 'Post'}`,
        postedAt: p.postedAt,
        url: p.url
      })),
      ...slack.map((s) => ({
        id: s.id,
        kind: 'slack' as const,
        title: s.text.split('\n')[0] || s.text,
        body: s.text,
        meta: `Slack · ${s.author} (${s.channel})`,
        postedAt: s.postedAt,
        url: s.url
      })),
      ...emails.map((e) => ({
        id: e.id,
        kind: 'email' as const,
        title: e.subject,
        body: e.preview,
        meta: `Mail · ${e.fromName}`,
        postedAt: e.receivedAt,
        url: e.url
      }))
    ].sort((a, b) => b.postedAt.localeCompare(a.postedAt))
  }, [state.announcements, state.piazza, state.slack, state.emails, id])

  const unreadUpdates = allUpdates.filter((u) => !state.user.read[u.id]).length

  const tabs: { id: CourseTab; label: string; count?: number }[] = [
    { id: 'overview', label: 'Overview', count: open.length },
    { id: 'files', label: 'Files', count: courseResources.length },
    { id: 'grades', label: 'Grades', count: grades.length },
    { id: 'updates', label: 'Updates', count: unreadUpdates || allUpdates.length }
  ]

  return (
    <>
      <button onClick={() => navigate('/courses')} className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted hover:text-fg">
        <ArrowLeft size={14} /> Courses
      </button>

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
            <span className="text-xs font-semibold text-muted">{c.code}</span>
            {c.credits ? <span className="text-xs text-muted">· {c.credits} credits</span> : null}
            {c.section ? <span className="text-xs text-muted">· Section {c.section}</span> : null}
          </div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-fg sm:text-2xl">{c.name}</h1>
          {c.instructor && <p className="mt-0.5 text-xs text-muted">{c.instructor}</p>}
        </div>

        <div className="flex items-center gap-2">
          {c.url && (
            <Button size="sm" variant="default" onClick={() => window.hub.openExternal(c.url!)}>
              <ExternalLink size={13} /> LMS
            </Button>
          )}
          <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
            <Plus size={14} /> To-do
          </Button>
        </div>
      </div>

      {/* Clean 4-tab switcher so phone & desktop stay compact with zero endless scrolling */}
      <div className="no-scrollbar -mx-4 mb-5 flex gap-1 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <div className="inline-flex w-full rounded-xl border border-line bg-panel-2 p-1 sm:w-auto">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs font-medium whitespace-nowrap transition-all sm:flex-none',
                tab === t.id ? 'bg-panel font-semibold text-fg shadow-2xs' : 'text-muted hover:text-fg'
              )}
            >
              <span>{t.label}</span>
              {!!t.count && <span className="text-[11px] text-muted tabular-nums">{t.count}</span>}
            </button>
          ))}
        </div>
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <Card>
              <SectionHeader title="Upcoming deadlines" count={open.length} />
              <div className="divide-y divide-line border-t border-line">
                {open.map((i) => (
                  <DeadlineRow key={i.id} item={i} compact />
                ))}
                {open.length === 0 && <EmptyState icon={<Clock size={18} />} title="Nothing open right now" />}
              </div>
              {refItems.length > 0 && (
                <details className="border-t border-line">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-2.5 text-xs text-muted hover:text-fg sm:px-5">
                    <Bookmark size={12} /> Reference &amp; Optional Info ({refItems.length})
                  </summary>
                  <div className="divide-y divide-line border-t border-line">
                    {refItems.map((i) => (
                      <DeadlineRow key={i.id} item={i} compact />
                    ))}
                  </div>
                </details>
              )}
              {done.length > 0 && (
                <details className="border-t border-line">
                  <summary className="cursor-pointer px-4 py-2.5 text-xs text-muted hover:text-fg sm:px-5">
                    Completed ({done.length})
                  </summary>
                  <div className="divide-y divide-line border-t border-line">
                    {done.map((i) => (
                      <DeadlineRow key={i.id} item={i} compact />
                    ))}
                  </div>
                </details>
              )}
            </Card>
          </div>

          <div className="space-y-5 lg:col-span-5">
            {(c.officialGrade || standing.percent !== null) && (
              <Card className="flex items-center justify-between gap-4 p-4 sm:p-5">
                {standing.percent !== null ? (
                  <div>
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <span>Current standing</span>
                      {relZ.z !== null && (
                        <span className={cn('rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', zTone(relZ.z))}>
                          {fmtZ(relZ.z)}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-3xl font-semibold text-fg tabular-nums">{standing.percent.toFixed(1)}%</div>
                    {standing.weightCovered > 0 && (
                      <div className="mt-1 text-xs text-muted">{standing.weightCovered}% of course graded</div>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="text-xs text-muted">Official Zambeel Grade</div>
                    <div className={cn('mt-1 text-3xl font-bold', letterTone(c.officialGrade))}>{c.officialGrade}</div>
                  </div>
                )}
                {c.officialGrade && standing.percent !== null && (
                  <div className="text-right">
                    <div className="text-xs text-muted">Zambeel</div>
                    <div className={cn('mt-1 text-3xl font-bold', letterTone(c.officialGrade))}>{c.officialGrade}</div>
                  </div>
                )}
              </Card>
            )}

            <Card>
              <SectionHeader
                title="Class schedule"
                action={
                  <button onClick={() => setEditingSchedule(true)} className="text-xs font-medium text-muted hover:text-fg">
                    {sessions.length > 0 ? 'Edit' : '+ Add'}
                  </button>
                }
              />
              <div className="divide-y divide-line border-t border-line">
                {sessions.map((s) => (
                  <div key={s.id} className="flex items-center gap-3 px-4 py-3 text-xs sm:px-5">
                    <span className="w-9 font-semibold text-fg">{DAY[s.day]}</span>
                    <span className="text-muted tabular-nums">
                      {fmtClock(s.start)} – {fmtClock(s.end)}
                    </span>
                    {s.location && (
                      <span className="ml-auto inline-flex items-center gap-1 text-muted">
                        <MapPin size={11} /> {s.location}
                      </span>
                    )}
                  </div>
                ))}
                {sessions.length === 0 && (
                  <p className="px-4 py-5 text-center text-xs text-muted">No weekly slots added yet.</p>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}

      {tab === 'files' && (
        <Card>
          {courseResources.length > 0 && (
            <div className="space-y-3 border-b border-line p-4 sm:px-5">
              <div className="relative">
                <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
                <input
                  className="h-9 w-full rounded-xl border border-line bg-panel-2/60 pr-3 pl-9 text-sm outline-none focus:border-fg focus:bg-panel"
                  placeholder="Filter slides, labs, readings…"
                  value={resQuery}
                  onChange={(e) => setResQuery(e.target.value)}
                />
              </div>
              {resourceFolders.length > 1 && (
                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  <Chip active={resFolder === 'all'} onClick={() => setResFolder('all')}>
                    All ({courseResources.length})
                  </Chip>
                  {resourceFolders.map((f) => (
                    <Chip key={f} active={resFolder === f} onClick={() => setResFolder(f)}>
                      <Folder size={11} /> {f}
                    </Chip>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="divide-y divide-line">
            {filteredResources.map((r) => (
              <ResourceRow key={r.id} resource={r} course={c} />
            ))}
            {filteredResources.length === 0 && (
              <EmptyState icon={<FolderOpen size={18} />} title="No files found" />
            )}
          </div>
        </Card>
      )}

      {tab === 'grades' && (
        <Card>
          <div className="divide-y divide-line">
            {grades.map((g) => {
              const p = g.letterGrade ? null : pct(g.score, g.max)
              const z = g.letterGrade ? null : computeZScore(g.score, g.classAverage, g.stdDev)
              const bracketInfo = fmtBracketSummary(g)
              const approxPrefix = g.statsFromChart ? '~' : ''
              const isEditing = editingGradeId === g.id
              return (
                <div
                  key={g.id}
                  onClick={() => !g.letterGrade && setEditingGradeId(isEditing ? null : g.id)}
                  className={cn('px-4 py-3 transition-colors sm:px-5', !g.letterGrade && 'cursor-pointer hover:bg-panel-2/40')}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-fg">{g.title}</span>
                        {g.source === 'zambeel' && (
                          <span className="shrink-0 rounded bg-panel-2 px-1.5 py-0.5 text-[9.5px] font-medium text-muted">
                            Zambeel
                          </span>
                        )}
                        {g.topPercent !== undefined && (
                          <span
                            className={cn(
                              'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                              topTone(g.topPercent)
                            )}
                            title={bracketInfo ?? undefined}
                          >
                            Top {g.topPercent}%
                          </span>
                        )}
                        {z !== null && (
                          <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', zTone(z))}>
                            {fmtZ(z, g.statsFromChart)}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                        <span>
                          {feedTime(g.releasedAt)}
                          {g.weight ? ` · ${g.weight}%` : ''}
                        </span>
                        {(g.classAverage !== undefined || g.stdDev !== undefined || bracketInfo) && (
                          <span className="tabular-nums">
                            · {[
                              g.classAverage !== undefined ? `${approxPrefix}Mean ${g.classAverage}` : null,
                              g.stdDev !== undefined ? `${approxPrefix}SD ${g.stdDev}` : null,
                              bracketInfo
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      {g.letterGrade ? (
                        <>
                          <div className={cn('text-base font-bold', letterTone(g.letterGrade))}>{g.letterGrade}</div>
                          {g.score !== null && (
                            <div className="text-[11px] text-muted">{g.score.toFixed(2)} GPA</div>
                          )}
                        </>
                      ) : (
                        <>
                          <div className="text-sm font-semibold text-fg">
                            {g.score ?? '–'}
                            <span className="font-normal text-muted">/{g.max}</span>
                          </div>
                          {p !== null && (
                            <div className={cn('text-[11px] font-medium', p >= 80 ? 'text-ok' : p >= 60 ? 'text-warn' : 'text-danger')}>
                              {p.toFixed(0)}%
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  {isEditing && <GradeStatsEditor grade={g} onClose={() => setEditingGradeId(null)} />}
                </div>
              )
            })}
            {grades.length === 0 && <EmptyState icon={<GraduationCap size={18} />} title="No grades posted yet" />}
          </div>
        </Card>
      )}

      {tab === 'updates' && (
        <Card>
          {unreadUpdates > 0 && (
            <div className="flex items-center justify-between border-b border-line px-4 py-2.5 sm:px-5">
              <span className="text-xs text-muted">{unreadUpdates} unread</span>
              <button onClick={() => markRead(allUpdates.map((u) => u.id))} className="text-xs font-medium text-fg hover:underline">
                Mark all read
              </button>
            </div>
          )}
          <div className="divide-y divide-line">
            {allUpdates.map((u) => {
              const isUnread = !state.user.read[u.id]
              const isExpanded = expandedId === u.id
              return (
                <div
                  key={u.id}
                  onClick={() => {
                    setExpandedId(isExpanded ? null : u.id)
                    markRead([u.id])
                  }}
                  className="flex cursor-pointer gap-3 px-4 py-3.5 transition hover:bg-panel-2/40 sm:px-5"
                >
                  <div className="pt-1.5">
                    <UnreadDot show={isUnread} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[11px] text-muted">
                      <span>{u.meta}</span>
                      <span className="ml-auto shrink-0">{feedTime(u.postedAt)}</span>
                    </div>
                    <div className={cn('mt-0.5 text-sm text-fg', !isExpanded && 'truncate', isUnread && 'font-semibold')}>
                      {u.title}
                    </div>
                    {u.body && u.body !== u.title && (
                      <p className={cn('selectable mt-1 text-xs leading-relaxed text-muted whitespace-pre-wrap', !isExpanded && 'line-clamp-2')}>
                        {u.body}
                      </p>
                    )}
                  </div>
                </div>
              )
            })}
            {allUpdates.length === 0 && <EmptyState icon={<Megaphone size={18} />} title="No updates yet" />}
          </div>
        </Card>
      )}

      {adding && <AddTodoDialog onClose={() => setAdding(false)} defaultCourseId={id} />}
      {editingSchedule && <TimetableDialog onClose={() => setEditingSchedule(false)} defaultCourseId={id} />}
    </>
  )
}
