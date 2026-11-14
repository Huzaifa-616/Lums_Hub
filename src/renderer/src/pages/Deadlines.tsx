import { useMemo, useState } from 'react'
import { ListChecks, Plus, Search } from 'lucide-react'
import type { SourceId } from '@shared/types'
import { SOURCE_LABELS } from '@shared/types'
import { useHub } from '@/store'
import { Button, Card, Chip, EmptyState, PageHeader } from '@/components/ui'
import { DeadlineRow } from '@/components/DeadlineRow'
import { AddTodoDialog } from '@/components/AddTodoDialog'
import { groupOf, isItemDone, type DeadlineGroup } from '@/lib/utils'

type Filter = 'upcoming' | 'overdue' | 'done' | 'all'
const GROUP_ORDER: DeadlineGroup[] = ['Overdue', 'Today', 'Tomorrow', 'This week', 'Next week', 'Later', 'Done']

export function DeadlinesPage() {
  const { state } = useHub()
  const [filter, setFilter] = useState<Filter>('upcoming')
  const [courseFilter, setCourseFilter] = useState<string | null>(null)
  const [sourceFilter, setSourceFilter] = useState<SourceId | null>(null)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)

  const sourcesPresent = useMemo(() => Array.from(new Set(state.items.map((i) => i.source))), [state.items])

  const filtered = state.items.filter((i) => {
    const done = isItemDone(i, state)
    const overdue = !done && new Date(i.due).getTime() < Date.now()
    if (filter === 'upcoming' && done) return false
    if (filter === 'overdue' && !overdue) return false
    if (filter === 'done' && !done) return false
    if (courseFilter && i.courseId !== courseFilter) return false
    if (sourceFilter && i.source !== sourceFilter) return false
    if (query && !`${i.title} ${i.description ?? ''}`.toLowerCase().includes(query.toLowerCase())) return false
    return true
  })

  const groups = new Map<DeadlineGroup, typeof filtered>()
  for (const item of filtered) {
    const g = groupOf(item, state)
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(item)
  }
  for (const [g, list] of groups) {
    list.sort((a, b) => (g === 'Done' ? b.due.localeCompare(a.due) : a.due.localeCompare(b.due)))
  }

  const counts = {
    upcoming: state.items.filter((i) => !isItemDone(i, state)).length,
    overdue: state.items.filter((i) => !isItemDone(i, state) && new Date(i.due).getTime() < Date.now()).length,
    done: state.items.filter((i) => isItemDone(i, state)).length,
    all: state.items.length
  }

  return (
    <>
      <PageHeader
        title="Deadlines"
        subtitle="Every assignment, quiz and exam from all your platforms, in one list."
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Plus size={16} /> Add to-do
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(['upcoming', 'overdue', 'done', 'all'] as Filter[]).map((f) => (
          <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
            {f[0].toUpperCase() + f.slice(1)} <span className="text-muted">{counts[f]}</span>
          </Chip>
        ))}
        <div className="ml-auto flex h-8 w-64 items-center gap-2 rounded-lg border border-line bg-panel px-3">
          <Search size={14} className="text-muted" />
          <input
            className="selectable w-full bg-transparent text-sm outline-none placeholder:text-muted"
            placeholder="Search deadlines…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Chip active={!courseFilter} onClick={() => setCourseFilter(null)}>
          All courses
        </Chip>
        {state.courses.map((c) => (
          <Chip key={c.id} active={courseFilter === c.id} color={c.color} onClick={() => setCourseFilter(courseFilter === c.id ? null : c.id)}>
            {c.code}
          </Chip>
        ))}
        {sourcesPresent.length > 1 && (
          <>
            <span className="mx-1 h-5 w-px bg-line" />
            {sourcesPresent.map((s) => (
              <Chip key={s} active={sourceFilter === s} onClick={() => setSourceFilter(sourceFilter === s ? null : s)}>
                {SOURCE_LABELS[s]}
              </Chip>
            ))}
          </>
        )}
      </div>

      <div className="space-y-5">
        {GROUP_ORDER.filter((g) => groups.has(g)).map((g) => (
          <Card key={g}>
            <div className="flex items-center gap-2 px-5 pt-4 pb-3">
              <h2 className={`text-[13px] font-semibold tracking-wide uppercase ${g === 'Overdue' ? 'text-rose-500' : ''}`}>{g}</h2>
              <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] text-muted">{groups.get(g)!.length}</span>
            </div>
            <div className="divide-y divide-line border-t border-line">
              {groups.get(g)!.map((i) => (
                <DeadlineRow key={i.id} item={i} />
              ))}
            </div>
          </Card>
        ))}
        {filtered.length === 0 && (
          <Card>
            <EmptyState icon={<ListChecks size={20} />} title="Nothing here" hint="Try a different filter, or add your own to-do." />
          </Card>
        )}
      </div>

      {adding && <AddTodoDialog onClose={() => setAdding(false)} defaultCourseId={courseFilter ?? undefined} />}
    </>
  )
}
