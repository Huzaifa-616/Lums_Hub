import { useState } from 'react'
import { ArrowLeft, BookOpen, Clock, ExternalLink, GraduationCap, Hash, Mail, MapPin, Megaphone, MessageSquare, Plus } from 'lucide-react'
import { useHub } from '@/store'
import { Button, Card, EmptyState, PageHeader, SectionHeader, UnreadDot } from '@/components/ui'
import { DeadlineRow } from '@/components/DeadlineRow'
import { AddTodoDialog } from '@/components/AddTodoDialog'
import { cn, courseStanding, dueLabel, feedTime, fmtClock, isItemDone, pct } from '@/lib/utils'

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function CoursesPage() {
  const { state, navigate } = useHub()
  return (
    <>
      <PageHeader title="Courses" subtitle={`${state.courses.length} courses this semester`} />
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {state.courses.map((c) => {
          const items = state.items.filter((i) => i.courseId === c.id && !isItemDone(i, state)).sort((a, b) => a.due.localeCompare(b.due))
          const next = items.find((i) => new Date(i.due).getTime() > Date.now())
          const standing = courseStanding(state.grades.filter((g) => g.courseId === c.id))
          const unread =
            state.announcements.filter((a) => a.courseId === c.id && !state.user.read[a.id]).length +
            state.emails.filter((e) => e.courseId === c.id && !state.user.read[e.id]).length +
            state.slack.filter((s) => s.courseId === c.id && !state.user.read[s.id]).length +
            (state.piazza ?? []).filter((p) => p.courseId === c.id && !state.user.read[p.id]).length
          const days = Array.from(new Set(state.sessions.filter((s) => s.courseId === c.id).map((s) => DAY[s.day])))
          return (
            <Card key={c.id} onClick={() => navigate(`/courses/${c.id}`)} className="overflow-hidden">
              <div className="h-1.5" style={{ backgroundColor: c.color }} />
              <div className="p-5">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="text-xs font-semibold" style={{ color: c.color }}>
                      {c.code}
                    </div>
                    <div className="mt-0.5 text-base leading-snug font-semibold">{c.name}</div>
                    {c.instructor && <div className="mt-1 text-xs text-muted">{c.instructor}</div>}
                  </div>
                  {standing.percent !== null && (
                    <div className="text-right">
                      <div className="text-xl font-semibold">{standing.percent.toFixed(0)}%</div>
                      <div className="text-[10px] text-muted">so far</div>
                    </div>
                  )}
                </div>
                <div className="mt-4 space-y-2 border-t border-line pt-4 text-xs">
                  <div className="flex items-center gap-2 text-muted">
                    <Clock size={13} />
                    {next ? (
                      <span className="truncate">
                        <span className="text-fg">{next.title}</span> · {dueLabel(next.due)}
                      </span>
                    ) : (
                      'Nothing due'
                    )}
                  </div>
                  <div className="flex items-center justify-between text-muted">
                    <span>{days.join(' · ') || 'No timetable'}</span>
                    <span className="flex items-center gap-3">
                      <span>{items.length} open</span>
                      {unread > 0 && <span className="rounded-full bg-accent/15 px-2 py-0.5 font-medium text-accent">{unread} new</span>}
                    </span>
                  </div>
                </div>
              </div>
            </Card>
          )
        })}
      </div>
      {state.courses.length === 0 && (
        <Card>
          <EmptyState icon={<BookOpen size={20} />} title="No courses yet" hint="Courses will appear automatically once LMS is connected." />
        </Card>
      )}
    </>
  )
}

export function CourseDetailPage({ id }: { id: string }) {
  const { state, course, navigate, markRead } = useHub()
  const [adding, setAdding] = useState(false)
  const c = course(id)
  if (!c) {
    return (
      <Card>
        <EmptyState icon={<BookOpen size={20} />} title="Course not found" />
      </Card>
    )
  }

  const items = state.items.filter((i) => i.courseId === id)
  const open = items.filter((i) => !isItemDone(i, state)).sort((a, b) => a.due.localeCompare(b.due))
  const done = items.filter((i) => isItemDone(i, state)).sort((a, b) => b.due.localeCompare(a.due))
  const grades = state.grades.filter((g) => g.courseId === id).sort((a, b) => b.releasedAt.localeCompare(a.releasedAt))
  const standing = courseStanding(grades)
  const announcements = state.announcements.filter((a) => a.courseId === id).sort((a, b) => b.postedAt.localeCompare(a.postedAt))
  const emails = state.emails.filter((e) => e.courseId === id).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
  const slack = state.slack.filter((s) => s.courseId === id).sort((a, b) => b.postedAt.localeCompare(a.postedAt))
  const piazza = (state.piazza ?? []).filter((p) => p.courseId === id).sort((a, b) => b.postedAt.localeCompare(a.postedAt))
  const sessions = state.sessions.filter((s) => s.courseId === id).sort((a, b) => a.day - b.day || a.start.localeCompare(b.start))

  return (
    <>
      <button onClick={() => navigate('/courses')} className="mb-4 flex items-center gap-1.5 text-xs text-muted hover:text-fg">
        <ArrowLeft size={14} /> All courses
      </button>
      <PageHeader
        title={`${c.code} · ${c.name}`}
        subtitle={c.instructor}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Plus size={16} /> Add to-do
          </Button>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <SectionHeader title="Upcoming" icon={<Clock size={15} />} count={open.length} />
            <div className="divide-y divide-line border-t border-line">
              {open.map((i) => (
                <DeadlineRow key={i.id} item={i} compact />
              ))}
              {open.length === 0 && <EmptyState icon={<Clock size={20} />} title="Nothing open for this course" />}
            </div>
            {done.length > 0 && (
              <details className="border-t border-line">
                <summary className="cursor-pointer px-5 py-3 text-xs text-muted hover:text-fg">Completed ({done.length})</summary>
                <div className="divide-y divide-line border-t border-line">
                  {done.map((i) => (
                    <DeadlineRow key={i.id} item={i} compact />
                  ))}
                </div>
              </details>
            )}
          </Card>

          <Card>
            <SectionHeader title="Announcements" icon={<Megaphone size={15} />} count={announcements.length} />
            <div className="divide-y divide-line border-t border-line">
              {announcements.map((a) => (
                <div key={a.id} className="flex gap-3 px-5 py-3.5" onMouseEnter={() => markRead([a.id])}>
                  <div className="pt-1.5">
                    <UnreadDot show={!state.user.read[a.id]} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{a.title}</span>
                      <span className="ml-auto text-[11px] text-muted">{feedTime(a.postedAt)}</span>
                    </div>
                    <p className="selectable mt-1 text-xs leading-relaxed text-muted">{a.body}</p>
                  </div>
                </div>
              ))}
              {announcements.length === 0 && <EmptyState icon={<Megaphone size={20} />} title="No announcements" />}
            </div>
          </Card>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Card>
              <SectionHeader title="Emails" icon={<Mail size={15} />} count={emails.length} />
              <div className="divide-y divide-line border-t border-line">
                {emails.map((e) => (
                  <div key={e.id} className="px-5 py-3" onMouseEnter={() => markRead([e.id])}>
                    <div className="flex items-center gap-2">
                      <UnreadDot show={!state.user.read[e.id]} />
                      <span className="truncate text-xs text-muted">{e.fromName}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted">{feedTime(e.receivedAt)}</span>
                    </div>
                    <div className="mt-1 truncate text-sm">{e.subject}</div>
                  </div>
                ))}
                {emails.length === 0 && <EmptyState icon={<Mail size={20} />} title="No emails" />}
              </div>
            </Card>
            <Card>
              <SectionHeader title="Slack" icon={<Hash size={15} />} count={slack.length} />
              <div className="divide-y divide-line border-t border-line">
                {slack.map((s) => (
                  <div key={s.id} className="px-5 py-3" onMouseEnter={() => markRead([s.id])}>
                    <div className="flex items-center gap-2">
                      <UnreadDot show={!state.user.read[s.id]} />
                      <span className="truncate text-xs text-muted">
                        {s.author} · {s.channel}
                      </span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted">{feedTime(s.postedAt)}</span>
                    </div>
                    <div className="mt-1 line-clamp-2 text-sm">{s.text}</div>
                  </div>
                ))}
                {slack.length === 0 && <EmptyState icon={<Hash size={20} />} title="No Slack messages" />}
              </div>
            </Card>
          </div>

          <Card>
            <SectionHeader title="Piazza" icon={<MessageSquare size={15} />} count={piazza.length} />
            <div className="divide-y divide-line border-t border-line">
              {piazza.map((p) => (
                <div key={p.id} className="px-5 py-3" onMouseEnter={() => markRead([p.id])}>
                  <div className="flex items-center gap-2">
                    <UnreadDot show={!state.user.read[p.id]} />
                    <span className="truncate text-xs text-muted">
                      {p.instructor ? 'Instructor' : 'Student'} · {p.kind}
                      {p.pinned ? ' · Pinned' : ''}
                    </span>
                    <span className="ml-auto shrink-0 text-[11px] text-muted">{feedTime(p.postedAt)}</span>
                    {p.url && (
                      <button
                        onClick={() => window.hub.openExternal(p.url!)}
                        className="rounded p-1 text-muted hover:text-fg"
                        title="Open in Piazza"
                      >
                        <ExternalLink size={12} />
                      </button>
                    )}
                  </div>
                  <div className="mt-1 truncate text-sm font-medium">{p.subject}</div>
                  {p.snippet && <p className="selectable mt-0.5 line-clamp-2 text-xs text-muted">{p.snippet}</p>}
                </div>
              ))}
              {piazza.length === 0 && <EmptyState icon={<MessageSquare size={20} />} title="No Piazza posts" />}
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <div className="text-xs text-muted">Current standing</div>
            <div className="mt-1 text-4xl font-semibold">{standing.percent !== null ? `${standing.percent.toFixed(1)}%` : '–'}</div>
            {standing.weightCovered > 0 && (
              <>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-panel-2">
                  <div className="h-full rounded-full" style={{ width: `${Math.min(100, standing.weightCovered)}%`, backgroundColor: c.color }} />
                </div>
                <div className="mt-1.5 text-[11px] text-muted">{standing.weightCovered}% of the course has been graded so far</div>
              </>
            )}
          </Card>

          <Card>
            <SectionHeader title="Grades" icon={<GraduationCap size={15} />} />
            <div className="space-y-1 px-2 pb-3">
              {grades.map((g) => {
                const p = pct(g.score, g.max)
                return (
                  <div key={g.id} className="flex items-center justify-between rounded-lg px-3 py-2 hover:bg-panel-2/60">
                    <span className="truncate text-sm">{g.title}</span>
                    <span className={cn('text-sm font-semibold', p !== null && (p >= 80 ? 'text-ok' : p >= 60 ? 'text-warn' : 'text-danger'))}>
                      {g.score ?? '–'}/{g.max}
                    </span>
                  </div>
                )
              })}
              {grades.length === 0 && <EmptyState icon={<GraduationCap size={20} />} title="No grades yet" />}
            </div>
          </Card>

          <Card>
            <SectionHeader title="Schedule" icon={<Clock size={15} />} />
            <div className="space-y-2 px-4 pb-4">
              {sessions.map((s) => (
                <div key={s.id} className="flex items-center gap-3 rounded-lg bg-panel-2/50 px-3 py-2 text-xs">
                  <span className="w-9 font-semibold">{DAY[s.day]}</span>
                  <span className="text-muted">
                    {fmtClock(s.start)} – {fmtClock(s.end)}
                  </span>
                  {s.location && (
                    <span className="ml-auto flex items-center gap-1 text-muted">
                      <MapPin size={11} />
                      {s.location}
                    </span>
                  )}
                </div>
              ))}
              {sessions.length === 0 && <p className="px-1 text-xs text-muted">No timetable yet.</p>}
            </div>
          </Card>
        </div>
      </div>

      {adding && <AddTodoDialog onClose={() => setAdding(false)} defaultCourseId={id} />}
    </>
  )
}
