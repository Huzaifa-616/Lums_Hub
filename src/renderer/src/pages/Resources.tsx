import { useState, type ReactNode } from 'react'
import {
  Archive,
  Download,
  ExternalLink,
  FileCode,
  FileSpreadsheet,
  FileText,
  Folder,
  Presentation
} from 'lucide-react'
import type { Course, CourseResource } from '@shared/types'
import { CourseTag } from '@/components/ui'
import { cn, feedTime } from '@/lib/utils'

export function fmtBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function fileBadge(r: CourseResource): { label: string; tone: string; icon: ReactNode } {
  const lower = `${r.title} ${r.url} ${r.mimeType ?? ''}`.toLowerCase()
  if (lower.includes('.pdf') || lower.includes('application/pdf')) {
    return { label: 'PDF', tone: 'bg-danger/12 text-danger', icon: <FileText size={16} /> }
  }
  if (lower.includes('.ppt') || lower.includes('powerpoint') || lower.includes('presentation')) {
    return { label: 'SLIDES', tone: 'bg-warn/12 text-warn', icon: <Presentation size={16} /> }
  }
  if (lower.includes('.xls') || lower.includes('.csv') || lower.includes('excel') || lower.includes('spreadsheet')) {
    return { label: 'SHEET', tone: 'bg-ok/12 text-ok', icon: <FileSpreadsheet size={16} /> }
  }
  if (lower.includes('.zip') || lower.includes('.rar') || lower.includes('.7z') || lower.includes('tar')) {
    return { label: 'ZIP', tone: 'bg-accent-soft text-accent', icon: <Archive size={16} /> }
  }
  if (/\.(py|cpp|c|h|js|ts|java|ipynb)\b/.test(lower)) {
    return { label: 'CODE', tone: 'bg-ok/12 text-ok', icon: <FileCode size={16} /> }
  }
  if (lower.includes('.doc') || lower.includes('msword') || lower.includes('wordprocessingml')) {
    return { label: 'DOC', tone: 'bg-info/12 text-info', icon: <FileText size={16} /> }
  }
  return { label: 'FILE', tone: 'bg-panel-2 text-muted', icon: <FileText size={16} /> }
}

export function ResourceRow({
  resource,
  course,
  showCourse = false
}: {
  resource: CourseResource
  course?: Course
  showCourse?: boolean
}) {
  const [busy, setBusy] = useState<'open' | 'save' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const badge = fileBadge(resource)
  const sizeLabel = fmtBytes(resource.size)

  const handleOpen = async () => {
    if (busy) return
    setErr(null)
    setBusy('open')
    try {
      await window.hub.openResource(resource)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (busy) return
    setErr(null)
    setBusy('save')
    try {
      await window.hub.downloadResource(resource)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div
      onClick={handleOpen}
      className="group flex cursor-pointer items-center gap-3 px-4 py-3 transition hover:bg-panel-2/40 active:bg-panel-2/60 sm:px-5"
    >
      <div className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl', badge.tone)}>
        {badge.icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold text-fg group-hover:text-accent">{resource.title}</span>
          <span className={cn('hidden shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold sm:inline', badge.tone)}>
            {badge.label}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          {showCourse && course && <CourseTag course={course} />}
          {resource.folder && (
            <span className="inline-flex max-w-[160px] items-center gap-1 truncate sm:max-w-none">
              <Folder size={11} className="shrink-0" />
              <span className="truncate">{resource.folder}</span>
            </span>
          )}
          {sizeLabel && <span>· {sizeLabel}</span>}
          {resource.updatedAt && <span className="hidden sm:inline">· {feedTime(resource.updatedAt)}</span>}
        </div>
        {err && <div className="mt-1 text-xs text-danger">{err}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          onClick={(e) => {
            e.stopPropagation()
            void handleOpen()
          }}
          disabled={!!busy}
          className="inline-flex h-8 items-center gap-1 rounded-xl border border-line bg-panel px-2.5 text-xs font-medium text-fg transition hover:bg-panel-2 active:scale-95 disabled:opacity-50"
          title="Open file"
        >
          <ExternalLink size={12} />
          <span className="hidden sm:inline">{busy === 'open' ? 'Opening…' : 'Open'}</span>
        </button>
        <button
          onClick={handleSave}
          disabled={!!busy}
          className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-line bg-panel text-muted transition hover:bg-panel-2 hover:text-fg active:scale-95 disabled:opacity-50"
          title="Download file"
        >
          <Download size={13} />
        </button>
      </div>
    </div>
  )
}
