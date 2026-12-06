import { useState } from 'react'
import { Calendar, Plus, Trash2, X } from 'lucide-react'
import type { ClassSession } from '@shared/types'
import { useHub } from '@/store'
import { Button, Chip } from './ui'
import { fmtClock } from '@/lib/utils'

const DAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' }
]

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function TimetableDialog({
  onClose,
  defaultCourseId
}: {
  onClose(): void
  defaultCourseId?: string
}) {
  const { state, course, addClassSessions, deleteClassSession } = useHub()
  const [courseId, setCourseId] = useState(defaultCourseId ?? state.courses[0]?.id ?? '')
  const [selectedDays, setSelectedDays] = useState<number[]>([1, 3])
  const [start, setStart] = useState('10:00')
  const [end, setEnd] = useState('11:15')
  const [location, setLocation] = useState('')
  const [kind, setKind] = useState<NonNullable<ClassSession['kind']>>('lecture')
  const [err, setErr] = useState<string | null>(null)

  const toggleDay = (d: number) => {
    setSelectedDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()))
  }

  const handleAddSlot = async () => {
    setErr(null)
    if (!courseId) {
      setErr('Choose a course first.')
      return
    }
    if (selectedDays.length === 0) {
      setErr('Select at least one day.')
      return
    }
    if (!start || !end || start >= end) {
      setErr('End time must be after start time.')
      return
    }
    await addClassSessions(
      selectedDays.map((day) => ({
        courseId,
        day,
        start,
        end,
        location: location.trim() || undefined,
        kind
      }))
    )
    setLocation('')
  }

  const filteredSessions = [...state.sessions]
    .filter((s) => !defaultCourseId || s.courseId === defaultCourseId)
    .sort((a, b) => a.day - b.day || a.start.localeCompare(b.start))

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-4" onClick={onClose}>
      <div
        className="sheet-in flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-line bg-panel pb-[env(safe-area-inset-bottom)] shadow-xl sm:rounded-2xl sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Calendar size={15} className="text-fg" />
            <h2 className="text-sm font-semibold text-fg">Class Schedule Slots</h2>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-fg">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="space-y-3 rounded-xl border border-line bg-panel-2/40 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-muted">Course</label>
                <select
                  className="h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-fg"
                  value={courseId}
                  onChange={(e) => setCourseId(e.target.value)}
                >
                  {state.courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted">Type</label>
                <select
                  className="h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-fg"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as NonNullable<ClassSession['kind']>)}
                >
                  <option value="lecture">Lecture</option>
                  <option value="lab">Lab</option>
                  <option value="recitation">Recitation</option>
                  <option value="tutorial">Tutorial</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-muted">Days</label>
              <div className="flex flex-wrap gap-1.5">
                {DAYS.map((d) => (
                  <Chip key={d.day} active={selectedDays.includes(d.day)} onClick={() => toggleDay(d.day)}>
                    {d.label}
                  </Chip>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs text-muted">Start</label>
                <input
                  type="time"
                  className="h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-fg"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted">End</label>
                <input
                  type="time"
                  className="h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-fg"
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="mb-1 block text-xs text-muted">Room</label>
                <input
                  className="selectable h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-fg"
                  placeholder="e.g. SSE 10-201"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span>{err && <span className="text-xs text-danger">{err}</span>}</span>
              <Button size="sm" variant="primary" onClick={handleAddSlot}>
                <Plus size={14} /> Add slot
              </Button>
            </div>
          </div>

          {filteredSessions.length > 0 && (
            <div className="divide-y divide-line rounded-xl border border-line">
              {filteredSessions.map((s) => {
                const c = course(s.courseId)
                return (
                  <div key={s.id} className="flex items-center gap-2.5 px-3.5 py-2.5 text-xs">
                    <span className="h-3 w-1 shrink-0 rounded-full" style={{ backgroundColor: c?.color ?? '#888' }} />
                    <span className="w-8 font-semibold">{DAY_NAMES[s.day]}</span>
                    <span className="text-muted tabular-nums">
                      {fmtClock(s.start)} – {fmtClock(s.end)}
                    </span>
                    <span className="font-medium">{c?.code ?? s.courseId}</span>
                    {s.location && <span className="truncate text-muted">· {s.location}</span>}
                    <button
                      onClick={() => deleteClassSession(s.id)}
                      className="ml-auto rounded p-1 text-muted hover:bg-danger/10 hover:text-danger"
                      title="Remove slot"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
