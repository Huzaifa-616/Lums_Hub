import { useMemo, useState } from 'react'
import { Bookmark, ListChecks, Plus, Search } from 'lucide-react'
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

  const gradedItems = useMemo(() => state.items.filter((i) => !i.isReference), [state.items])
  const sourcesPresent = useMemo(() => Array.from(new Set(state.items.map((i) => i.source))), [state.items])

  const matchesScope = (i: (typeof state.items)[number]) => {
    if (courseFilter && i.courseId !== courseFilter) return false
    if (sourceFilter && i.source !== sourceFilter) return false
    if (query && !`${i.title} ${i.description ?? ''}`.toLowerCase().includes(query.toLowerCase())) return false
    return true
  }

  const filtered = gradedItems.filter((i) => {
    const done = isItemDone(i, state)
    const overdue = !done && new Date(i.due).getTime() < Date.now()
    if (filter === 'upcoming' && done) return false
    if (filter === 'overdue' && !overdue) return false
    if (filter === 'done' && !done) return false
    return matchesScope(i)
  })

  const referenceItems = state.items
    .filter((i) => i.isReference && !isItemDone(i, state) && matchesScope(i))
    .sort((a, b) => a.due.localeCompare(b.due))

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
    upcoming: gradedItems.filter((i) => !isItemDone(i, state)).length,
    overdue: gradedItems.filter((i) => !isItemDone(i, state) && new Date(i.due).getTime() < Date.now()).length,
    done: gradedItems.filter((i) => isItemDone(i, state)).length,
    all: gradedItems.length
  }

  return (
    <>
      <PageHeader
        title="Deadlines"
        actions={
          <Button variant="primary" size="sm" onClick={() => setAdding(true)}>
            <Plus size={15} /> Add to-do
          </Button>
        }
      />

      {/* Search + status chips */}
      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="no-scrollbar -mx-4 flex items-center gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
          {(['upcoming', 'overdue', 'done', 'all'] as Filter[]).map((f) => (
            <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
              {f[0].toUpperCase() + f.slice(1)} <span className="opacity-70">{counts[f]}</span>
            </Chip>
          ))}
        </div>
        <div className="flex h-9 w-full items-center gap-2 rounded-full border border-line bg-panel px-3.5 sm:ml-auto sm:w-64">
          <Search size={14} className="shrink-0 text-muted" />
          <input
            className="selectable w-full bg-transparent text-sm outline-none placeholder:text-muted"
            placeholder="Search tasks…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {/* Course & source chips (horizontally scrollable on phone) */}
      <div className="no-scrollbar -mx-4 mb-5 flex items-center gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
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
            <span className="mx-1 h-5 w-px shrink-0 bg-line" />
            {sourcesPresent.map((s) => (
              <Chip key={s} active={sourceFilter === s} onClick={() => setSourceFilter(sourceFilter === s ? null : s)}>
                {SOURCE_LABELS[s]}
              </Chip>
            ))}
          </>
        )}
      </div>

      <div className="space-y-4">
        {GROUP_ORDER.filter((g) => groups.has(g)).map((g) => (
          <Card key={g}>
            <div className="flex items-center gap-2 px-4 pt-4 pb-3 sm:px-5">
              <h2 className={`text-sm font-bold tracking-tight ${g === 'Overdue' ? 'text-danger' : 'text-fg'}`}>{g}</h2>
              <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] font-semibold text-muted">{groups.get(g)!.length}</span>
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
            <EmptyState icon={<ListChecks size={20} />} title="Nothing here" hint="Try another filter or add a task of your own." />
          </Card>
        )}

        {referenceItems.length > 0 && filter !== 'done' && (
          <Card>
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3.5 text-xs font-semibold text-muted hover:text-fg sm:px-5">
                <span className="inline-flex items-center gap-2">
                  <Bookmark size={13} />
                  Reference &amp; Optional Info
                  <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] font-semibold text-muted">
                    {referenceItems.length}
                  </span>
                </span>
                <span className="text-[11px] font-normal text-muted">Quiet · no reminders</span>
              </summary>
              <div className="divide-y divide-line border-t border-line">
                {referenceItems.map((i) => (
                  <DeadlineRow key={i.id} item={i} />
                ))}
              </div>
            </details>
          </Card>
        )}
      </div>

      {adding && <AddTodoDialog onClose={() => setAdding(false)} defaultCourseId={courseFilter ?? undefined} />}
    </>
  )
}
