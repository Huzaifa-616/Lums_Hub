import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { format } from 'date-fns'
import type { ItemType } from '@shared/types'
import { useHub } from '@/store'
import { TYPE_LABEL } from '@/lib/utils'
import { Button } from './ui'

export function AddTodoDialog({ onClose, defaultCourseId }: { onClose: () => void; defaultCourseId?: string }) {
  const { state, addTodo } = useHub()
  const tomorrow = new Date(Date.now() + 24 * 3600_000)
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(format(tomorrow, 'yyyy-MM-dd'))
  const [time, setTime] = useState('23:59')
  const [courseId, setCourseId] = useState(defaultCourseId ?? '')
  const [type, setType] = useState<ItemType>('todo')
  const [description, setDescription] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = () => {
    if (!title.trim()) return
    const due = new Date(`${date}T${time}`).toISOString()
    addTodo({ title, due, courseId: courseId || undefined, type, description: description || undefined })
    onClose()
  }

  const field =
    'h-9 w-full rounded-lg border border-line bg-panel-2 px-3 text-sm outline-none focus:border-accent selectable'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-[440px] rounded-2xl border border-line bg-panel p-5 shadow-2xl animate-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold">Add a to-do</h3>
          <button onClick={onClose} className="rounded-md p-1 text-muted hover:bg-panel-2">
            <X size={16} />
          </button>
        </div>
        <div className="space-y-3">
          <input
            ref={inputRef}
            className={field}
            placeholder="What do you need to do?"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
          <div className="grid grid-cols-2 gap-3">
            <input type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} />
            <input type="time" className={field} value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <select className={field} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">No course</option>
              {state.courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>
            <select className={field} value={type} onChange={(e) => setType(e.target.value as ItemType)}>
              {(Object.keys(TYPE_LABEL) as ItemType[]).map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </div>
          <textarea
            className={field + ' h-20 resize-none py-2'}
            placeholder="Notes (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={!title.trim()}>
            Add to-do
          </Button>
        </div>
      </div>
    </div>
  )
}
