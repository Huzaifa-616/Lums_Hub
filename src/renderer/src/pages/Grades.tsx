import { useEffect, useState } from 'react'
import { GraduationCap } from 'lucide-react'
import type { Grade } from '@shared/types'
import { computeZScore, courseRelativeZ } from '@shared/gradeStats'
import { useHub } from '@/store'
import { Card, EmptyState, PageHeader } from '@/components/ui'
import { StudyTabs } from '@/components/Sidebar'
import { cn, courseStanding, feedTime, letterTone, pct } from '@/lib/utils'

function tone(p: number | null) {
  if (p === null) return 'text-muted'
  return p >= 80 ? 'text-ok' : p >= 60 ? 'text-warn' : 'text-danger'
}

export function zTone(z: number): string {
  if (z >= 0.5) return 'bg-ok/12 text-ok'
  if (z >= -0.35) return 'bg-panel-2 text-fg'
  if (z >= -1.0) return 'bg-warn/14 text-warn'
  return 'bg-danger/12 text-danger'
}

export function topTone(topPct: number): string {
  if (topPct <= 30) return 'bg-ok/12 text-ok'
  if (topPct <= 60) return 'bg-panel-2 text-fg'
  if (topPct <= 82) return 'bg-warn/14 text-warn'
  return 'bg-danger/12 text-danger'
}

export function fmtZ(z: number, approx = false): string {
  return `${approx ? '~' : ''}${z >= 0 ? '+' : ''}${z.toFixed(2)} SD`
}

export function fmtBracketSummary(g: Grade): string | null {
  if (!g.totalGraded || g.sameBracketCount === undefined || !g.bracketLabel) return null
  const rangeLabel = g.bracketLabel.includes('%') ? g.bracketLabel : `${g.bracketLabel}%`
  if (g.strictlyAboveCount !== undefined && g.strictlyAboveCount > 0) {
    return `${g.strictlyAboveCount} above · ${g.sameBracketCount}/${g.totalGraded} in ${rangeLabel}`
  }
  return `${g.sameBracketCount}/${g.totalGraded} in ${rangeLabel}`
}

export function GradeStatsEditor({ grade, onClose }: { grade: Grade; onClose: () => void }) {
  const { setGradeStats } = useHub()
  const [mean, setMean] = useState(grade.classAverage !== undefined ? String(grade.classAverage) : '')
  const [sd, setSd] = useState(grade.stdDev !== undefined ? String(grade.stdDev) : '')
  const [median, setMedian] = useState(grade.median !== undefined ? String(grade.median) : '')

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    const m = mean.trim() ? parseFloat(mean) : undefined
    const s = sd.trim() ? parseFloat(sd) : undefined
    const med = median.trim() ? parseFloat(median) : undefined
    await setGradeStats(grade.id, {
      mean: m !== undefined && !Number.isNaN(m) ? m : undefined,
      sd: s !== undefined && !Number.isNaN(s) && s > 0 ? s : undefined,
      median: med !== undefined && !Number.isNaN(med) ? med : undefined
    })
    onClose()
  }

  return (
    <form
      onSubmit={handleSave}
      onClick={(e) => e.stopPropagation()}
      className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel-2/50 p-2.5"
    >
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] text-muted">Mean</span>
        <input
          type="number"
          step="any"
          placeholder={`/${grade.max}`}
          value={mean}
          onChange={(e) => setMean(e.target.value)}
          className="h-7 w-18 rounded-lg border border-line bg-panel px-2 text-xs text-fg tabular-nums outline-none focus:border-fg"
        />
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] text-muted">SD</span>
        <input
          type="number"
          step="any"
          placeholder="e.g. 12.4"
          value={sd}
          onChange={(e) => setSd(e.target.value)}
          className="h-7 w-18 rounded-lg border border-line bg-panel px-2 text-xs text-fg tabular-nums outline-none focus:border-fg"
        />
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] text-muted">Med</span>
        <input
          type="number"
          step="any"
          placeholder="opt"
          value={median}
          onChange={(e) => setMedian(e.target.value)}
          className="h-7 w-16 rounded-lg border border-line bg-panel px-2 text-xs text-fg tabular-nums outline-none focus:border-fg"
        />
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        {(grade.classAverage !== undefined || grade.stdDev !== undefined) && (
          <button
            type="button"
            onClick={async () => {
              await setGradeStats(grade.id, null)
              onClose()
            }}
            className="h-7 rounded-lg px-2 text-[11px] text-danger hover:bg-danger/10"
          >
            Reset
          </button>
        )}
        <button type="button" onClick={onClose} className="h-7 rounded-lg border border-line bg-panel px-2 text-[11px] text-muted hover:text-fg">
          Cancel
        </button>
        <button type="submit" className="h-7 rounded-lg bg-accent px-2.5 text-[11px] font-semibold text-accent-fg">
          Save
        </button>
      </div>
    </form>
  )
}

export function GradesPage() {
  const { state, markRead, navigate } = useHub()
  const [editingGradeId, setEditingGradeId] = useState<string | null>(null)
  const unreadIds = state.grades.filter((g) => !state.user.read[g.id]).map((g) => g.id)

  useEffect(() => {
    if (unreadIds.length === 0) return
    const t = setTimeout(() => markRead(unreadIds), 2500)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadIds.join(',')])

  const activeCourses = state.courses.filter((c) => !c.isFutureTerm)
  const coursesWithGrades = state.courses.filter(
    (c) => !!c.officialGrade || c.zambeelStanding !== undefined || state.grades.some((g) => g.courseId === c.id)
  )

  const summary = state.zambeelSummary
  const enrolledCredits =
    summary?.totalCredits ?? activeCourses.reduce((acc, c) => acc + (c.credits ?? 0), 0)
  const zambeelGradeCount = state.grades.filter((g) => g.source === 'zambeel').length

  return (
    <>
      <StudyTabs />
      <PageHeader title="Grades" subtitle="LMS Gradebook, class distributions, Zambeel marks & GPA" />

      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card className="px-4 py-3">
          <div className="text-[11px] text-muted">Term GPA</div>
          <div className="mt-0.5 text-lg font-bold text-fg tabular-nums">
            {summary?.termGpa !== undefined ? summary.termGpa.toFixed(2) : '–'}
          </div>
          <div className="mt-0.5 text-[10px] text-muted">
            {summary?.termName ?? (summary?.termGpa !== undefined ? 'Zambeel' : 'Posts after finals')}
          </div>
        </Card>
        <Card className="px-4 py-3">
          <div className="text-[11px] text-muted">Cumulative GPA</div>
          <div className="mt-0.5 text-lg font-bold text-fg tabular-nums">
            {summary?.cgpa !== undefined ? summary.cgpa.toFixed(2) : '–'}
          </div>
          <div className="mt-0.5 text-[10px] text-muted">
            {summary?.cgpa !== undefined ? 'Official CGPA' : 'Zambeel'}
          </div>
        </Card>
        <Card className="px-4 py-3">
          <div className="text-[11px] text-muted">Enrolled Credits</div>
          <div className="mt-0.5 text-lg font-bold text-fg tabular-nums">
            {enrolledCredits > 0 ? `${enrolledCredits} cr` : '–'}
          </div>
          <div className="mt-0.5 text-[10px] text-muted">
            {enrolledCredits > 0 ? `${activeCourses.length} active courses` : 'Zambeel'}
          </div>
        </Card>
        <Card className="px-4 py-3">
          <div className="text-[11px] text-muted">Graded Courses</div>
          <div className="mt-0.5 text-lg font-bold text-fg tabular-nums">
            {coursesWithGrades.length}
            <span className="text-xs font-normal text-muted">/{activeCourses.length}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-muted">
            {zambeelGradeCount > 0 ? `${zambeelGradeCount} from Zambeel` : 'LMS + Zambeel'}
          </div>
        </Card>
      </div>

      {coursesWithGrades.length === 0 && (
        <Card>
          <EmptyState
            icon={<GraduationCap size={20} />}
            title="No grades yet"
            hint="Grades from LMS Gradebook and Zambeel (View My Grades) appear here automatically."
          />
        </Card>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {coursesWithGrades.map((c) => {
          const grades = state.grades
            .filter((g) => g.courseId === c.id)
            .sort((a, b) => b.releasedAt.localeCompare(a.releasedAt))
          const standing = courseStanding(grades, c.zambeelStanding)
          const relZ = courseRelativeZ(grades)
          return (
            <Card key={c.id} className="overflow-hidden">
              <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-4 sm:px-5">
                <button onClick={() => navigate(`/courses/${c.id}`)} className="flex min-w-0 items-center gap-3 text-left">
                  <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-bold text-fg">{c.code}</span>
                      {c.credits ? <span className="text-[11px] text-muted">· {c.credits} cr</span> : null}
                      {relZ.z !== null && (
                        <span className={cn('rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', zTone(relZ.z))}>
                          {fmtZ(relZ.z)}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-xs text-muted">{c.name}</div>
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-3 text-right">
                  {c.officialGrade && (
                    <div>
                      <div className={cn('text-xl font-bold', letterTone(c.officialGrade))}>{c.officialGrade}</div>
                      <div className="text-[10px] text-muted">official</div>
                    </div>
                  )}
                  {standing.percent !== null && (
                    <div>
                      <div className={cn('text-xl font-bold tabular-nums', tone(standing.percent))}>
                        {standing.percent.toFixed(1)}%
                      </div>
                      <div className="text-[10px] text-muted">
                        {standing.weightCovered > 0 ? `${standing.weightCovered}% graded` : 'average'}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="divide-y divide-line">
                {grades.map((g) => {
                  const p = g.letterGrade ? null : pct(g.score, g.max)
                  const z = g.letterGrade ? null : computeZScore(g.score, g.classAverage, g.stdDev)
                  const diffMean =
                    !g.letterGrade && g.score !== null && g.classAverage !== undefined ? g.score - g.classAverage : null
                  const bracketInfo = fmtBracketSummary(g)
                  const approxPrefix = g.statsFromChart ? '~' : ''
                  const isNew = !state.user.read[g.id]
                  const isEditing = editingGradeId === g.id
                  return (
                    <div
                      key={g.id}
                      onClick={() => !g.letterGrade && setEditingGradeId(isEditing ? null : g.id)}
                      className={cn(
                        'px-4 py-3 transition-colors sm:px-5',
                        !g.letterGrade && 'cursor-pointer hover:bg-panel-2/40',
                        isNew && 'bg-accent-soft/50'
                      )}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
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
                            {z !== null ? (
                              <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', zTone(z))}>
                                {fmtZ(z, g.statsFromChart)}
                              </span>
                            ) : diffMean !== null ? (
                              <span
                                className={cn(
                                  'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                                  diffMean >= 0 ? 'bg-ok/12 text-ok' : 'bg-warn/14 text-warn'
                                )}
                              >
                                {diffMean >= 0 ? '+' : ''}
                                {diffMean.toFixed(1)} vs mean
                              </span>
                            ) : null}
                            {isNew && (
                              <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[9px] font-bold text-accent-fg">
                                NEW
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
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
                        <div className="shrink-0 text-right">
                          {g.letterGrade ? (
                            <>
                              <div className={cn('text-base font-bold', letterTone(g.letterGrade))}>{g.letterGrade}</div>
                              {g.score !== null && (
                                <div className="text-[11px] text-muted tabular-nums">{g.score.toFixed(2)} GPA</div>
                              )}
                            </>
                          ) : (
                            <>
                              <div className="text-sm font-semibold text-fg tabular-nums">
                                {g.score ?? '–'}
                                <span className="font-normal text-muted">/{g.max}</span>
                              </div>
                              {p !== null && <div className={cn('text-[11px] font-semibold', tone(p))}>{p.toFixed(0)}%</div>}
                            </>
                          )}
                        </div>
                      </div>
                      {isEditing && <GradeStatsEditor grade={g} onClose={() => setEditingGradeId(null)} />}
                    </div>
                  )
                })}
              </div>
            </Card>
          )
        })}
      </div>
    </>
  )
}
