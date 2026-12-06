import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Clock,
  FolderOpen,
  Hash,
  Mail,
  Megaphone,
  MessageSquare,
  Search,
  X
} from 'lucide-react'
import type { CourseResource } from '@shared/types'
import { useHub } from '@/store'
import { CourseTag } from '@/components/ui'
import { dueLabel, feedTime } from '@/lib/utils'

interface SearchHit {
  id: string
  category: 'Course' | 'Resource' | 'Deadline' | 'Announcement' | 'Piazza' | 'Slack' | 'Email'
  title: string
  subtitle?: string
  courseId?: string
  icon: ReactNode
  onSelect: () => void
}

export function QuickSearchDialog({ onClose }: { onClose: () => void }) {
  const { state, course, navigate } = useHub()
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [busyResId, setBusyResId] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const openRes = async (r: CourseResource) => {
    setBusyResId(r.id)
    try {
      await window.hub.openResource(r)
      onClose()
    } finally {
      setBusyResId(null)
    }
  }

  const hits = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase()
    const out: SearchHit[] = []

    // 1. Courses
    for (const c of state.courses) {
      if (!q || `${c.code} ${c.name} ${c.instructor ?? ''}`.toLowerCase().includes(q)) {
        out.push({
          id: `c-${c.id}`,
          category: 'Course',
          title: `${c.code} · ${c.name}`,
          subtitle: c.instructor,
          courseId: c.id,
          icon: <BookOpen size={15} className="text-accent" />,
          onSelect: () => {
            navigate(`/courses/${c.id}`)
            onClose()
          }
        })
      }
    }

    // 2. Deadlines
    for (const i of state.items) {
      const c = course(i.courseId)
      if (!q || `${i.title} ${i.description ?? ''} ${c?.code ?? ''}`.toLowerCase().includes(q)) {
        out.push({
          id: `d-${i.id}`,
          category: 'Deadline',
          title: i.title,
          subtitle: dueLabel(i.due),
          courseId: i.courseId,
          icon: <Clock size={15} className="text-warn" />,
          onSelect: () => {
            navigate(i.courseId ? `/courses/${i.courseId}` : '/deadlines')
            onClose()
          }
        })
      }
    }

    // 3. Resources (306+ LMS files)
    for (const r of state.resources ?? []) {
      const c = course(r.courseId)
      if (!q || `${r.title} ${r.folder} ${c?.code ?? ''}`.toLowerCase().includes(q)) {
        out.push({
          id: `r-${r.id}`,
          category: 'Resource',
          title: r.title,
          subtitle: r.folder || 'LMS Resource',
          courseId: r.courseId,
          icon: <FolderOpen size={15} className="text-info" />,
          onSelect: () => openRes(r)
        })
      }
    }

    if (q) {
      // 4. Announcements
      for (const a of state.announcements) {
        const c = course(a.courseId)
        if (`${a.title} ${a.body} ${c?.code ?? ''}`.toLowerCase().includes(q)) {
          out.push({
            id: `a-${a.id}`,
            category: 'Announcement',
            title: a.title,
            subtitle: `${feedTime(a.postedAt)} · ${a.body.slice(0, 80)}`,
            courseId: a.courseId,
            icon: <Megaphone size={15} className="text-accent" />,
            onSelect: () => {
              navigate(a.courseId ? `/courses/${a.courseId}` : '/today')
              onClose()
            }
          })
        }
      }

      // 5. Piazza
      for (const p of state.piazza ?? []) {
        if (`${p.subject} ${p.snippet} ${p.className}`.toLowerCase().includes(q)) {
          out.push({
            id: `p-${p.id}`,
            category: 'Piazza',
            title: p.subject,
            subtitle: `${p.className} · ${p.snippet.slice(0, 80)}`,
            courseId: p.courseId,
            icon: <MessageSquare size={15} className="text-warn" />,
            onSelect: () => {
              if (p.url) window.hub.openExternal(p.url)
              else navigate('/inbox')
              onClose()
            }
          })
        }
      }

      // 6. Emails & Slack
      for (const e of state.emails) {
        if (`${e.subject} ${e.preview} ${e.fromName}`.toLowerCase().includes(q)) {
          out.push({
            id: `e-${e.id}`,
            category: 'Email',
            title: e.subject,
            subtitle: `${e.fromName} · ${feedTime(e.receivedAt)}`,
            courseId: e.courseId,
            icon: <Mail size={15} className="text-info" />,
            onSelect: () => {
              navigate('/inbox')
              onClose()
            }
          })
        }
      }
      for (const s of state.slack) {
        if (`${s.text} ${s.author} ${s.channel}`.toLowerCase().includes(q)) {
          out.push({
            id: `s-${s.id}`,
            category: 'Slack',
            title: s.text.slice(0, 90),
            subtitle: `${s.author} in ${s.channel}`,
            courseId: s.courseId,
            icon: <Hash size={15} className="text-accent" />,
            onSelect: () => {
              navigate('/inbox')
              onClose()
            }
          })
        }
      }
    }

    return out.slice(0, 25)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, state])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => Math.min(hits.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter' && hits[activeIdx]) {
      e.preventDefault()
      hits[activeIdx].onSelect()
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 p-3 pt-[max(0.75rem,calc(env(safe-area-inset-top)+0.5rem))] sm:p-4 sm:pt-20"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-[22px] border border-line bg-panel shadow-2xl animate-in"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          <Search size={16} className="text-muted" />
          <input
            ref={inputRef}
            className="flex-1 bg-transparent text-base outline-none placeholder:text-muted sm:text-sm"
            placeholder="Search files, deadlines, courses, messages…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {busyResId && <span className="text-xs text-accent">Opening file…</span>}
          <button onClick={onClose} className="rounded-lg p-1 text-muted hover:bg-panel-2 hover:text-fg">
            <X size={15} />
          </button>
        </div>

        <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto sm:max-h-96">
          {hits.map((h, idx) => (
            <button
              key={h.id}
              onClick={h.onSelect}
              onMouseEnter={() => setActiveIdx(idx)}
              className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition ${
                idx === activeIdx ? 'bg-accent/15' : 'hover:bg-panel-2/60'
              }`}
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-panel-2">
                {h.icon}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{h.title}</span>
                  <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">
                    {h.category}
                  </span>
                </div>
                {h.subtitle && <div className="truncate text-xs text-muted">{h.subtitle}</div>}
              </div>
              {h.courseId && <CourseTag course={course(h.courseId)} />}
            </button>
          ))}
          {hits.length === 0 && (
            <div className="py-10 text-center text-xs text-muted">
              No matches for "{query}" across courses, resources, deadlines, or messages.
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line bg-panel-2/40 px-4 py-2 text-[11px] text-muted">
          <span>↑↓ to navigate · Enter to open · Esc to close</span>
          <span>{(state.resources ?? []).length} LMS files indexed</span>
        </div>
      </div>
    </div>
  )
}
