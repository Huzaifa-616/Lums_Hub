import { useEffect } from 'react'
import { GraduationCap } from 'lucide-react'
import { useHub } from '@/store'
import { Card, EmptyState, PageHeader } from '@/components/ui'
import { cn, courseStanding, feedTime, pct } from '@/lib/utils'

function tone(p: number | null) {
  if (p === null) return 'text-muted'
  return p >= 80 ? 'text-emerald-500' : p >= 60 ? 'text-amber-500' : 'text-rose-500'
}

export function GradesPage() {
  const { state, markRead, navigate } = useHub()
  const unreadIds = state.grades.filter((g) => !state.user.read[g.id]).map((g) => g.id)

  // Grades count as "seen" a few seconds after you open this page
  useEffect(() => {
    if (unreadIds.length === 0) return
    const t = setTimeout(() => markRead(unreadIds), 2500)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadIds.join(',')])

  const coursesWithGrades = state.courses.filter((c) => state.grades.some((g) => g.courseId === c.id))

  return (
    <>
      <PageHeader title="Grades" subtitle="Marks released on LMS, grouped by course. New ones are highlighted." />

      {coursesWithGrades.length === 0 && (
        <Card>
          <EmptyState icon={<GraduationCap size={20} />} title="No grades yet" />
        </Card>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {coursesWithGrades.map((c) => {
          const grades = state.grades.filter((g) => g.courseId === c.id).sort((a, b) => b.releasedAt.localeCompare(a.releasedAt))
          const standing = courseStanding(grades)
          return (
            <Card key={c.id} className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-line px-5 py-4">
                <button onClick={() => navigate(`/courses/${c.id}`)} className="flex items-center gap-3 text-left">
                  <span className="h-9 w-1.5 rounded-full" style={{ backgroundColor: c.color }} />
                  <div>
                    <div className="text-sm font-semibold">{c.code}</div>
                    <div className="text-xs text-muted">{c.name}</div>
                  </div>
                </button>
                <div className="text-right">
                  <div className={cn('text-2xl font-semibold', tone(standing.percent))}>
                    {standing.percent !== null ? `${standing.percent.toFixed(1)}%` : '–'}
                  </div>
                  <div className="text-[10px] text-muted">
                    {standing.weightCovered > 0 ? `based on ${standing.weightCovered}% graded` : 'average'}
                  </div>
                </div>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] tracking-wide text-muted uppercase">
                    <th className="px-5 py-2 font-medium">Item</th>
                    <th className="px-2 py-2 text-right font-medium">Score</th>
                    <th className="px-2 py-2 font-medium">vs class avg</th>
                    <th className="px-5 py-2 text-right font-medium">Weight</th>
                  </tr>
                </thead>
                <tbody>
                  {grades.map((g) => {
                    const p = pct(g.score, g.max)
                    const avg = g.classAverage !== undefined ? pct(g.classAverage, g.max) : null
                    const isNew = !state.user.read[g.id]
                    return (
                      <tr key={g.id} className={cn('border-t border-line', isNew && 'bg-accent/[0.07]')}>
                        <td className="px-5 py-2.5">
                          <div className="flex items-center gap-2">
                            <span>{g.title}</span>
                            {isNew && <span className="rounded bg-accent px-1.5 text-[10px] font-semibold text-accent-fg">NEW</span>}
                          </div>
                          <div className="text-[11px] text-muted">{feedTime(g.releasedAt)}</div>
                        </td>
                        <td className="px-2 py-2.5 text-right whitespace-nowrap">
                          <span className="font-semibold">{g.score ?? '–'}</span>
                          <span className="text-muted">/{g.max}</span>
                          {p !== null && <div className={cn('text-[11px]', tone(p))}>{p.toFixed(0)}%</div>}
                        </td>
                        <td className="w-36 px-2 py-2.5">
                          {p !== null && (
                            <div className="relative h-2 rounded-full bg-panel-2">
                              <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, p)}%`, backgroundColor: c.color }} />
                              {avg !== null && (
                                <div
                                  className="absolute -top-1 -bottom-1 w-0.5 rounded bg-fg/70"
                                  style={{ left: `${Math.min(100, avg)}%` }}
                                  title={`Class average: ${avg.toFixed(0)}%`}
                                />
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-2.5 text-right text-xs text-muted">{g.weight ? `${g.weight}%` : '–'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </Card>
          )
        })}
      </div>
      {coursesWithGrades.length > 0 && (
        <p className="mt-4 text-xs text-muted">
          The bar shows your score and the thin line shows the class average. "So far" percentages only count work that has been graded, so they're an estimate.
        </p>
      )}
    </>
  )
}
