import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ExternalLink,
  Hash,
  Inbox as InboxIcon,
  Link2,
  Loader2,
  Mail,
  MessageSquare,
  Star
} from 'lucide-react'
import type { EmailTier, InboxDetail, InboxLink, InboxReply } from '@shared/types'
import { useHub } from '@/store'
import { Button, Card, Chip, CourseTag, EmptyState, PageHeader, UnreadDot } from '@/components/ui'
import { cn, feedTime } from '@/lib/utils'

type Tab = 'important' | 'outlook' | 'piazza' | 'slack'

interface Entry {
  id: string
  kind: 'email' | 'slack' | 'piazza'
  who: string
  where?: string
  title: string
  preview: string
  cachedBody?: string
  cachedLinks?: InboxLink[]
  cachedReplies?: InboxReply[]
  time: string
  courseId?: string
  tier?: EmailTier
  societyTag?: string
  url?: string
  replyCount?: number
}

const URL_RE = /(https?:\/\/[^\s<>()"'`]+)/gi

function RichText({ text }: { text: string }) {
  const lines = text.split('\n')
  return (
    <div className="selectable space-y-2.5 text-[13.5px] leading-relaxed text-fg/90 break-words">
      {lines.map((line, li) => {
        if (!line.trim()) return <div key={li} className="h-1" />
        const parts = line.split(URL_RE)
        return (
          <p key={li} className="whitespace-pre-wrap">
            {parts.map((part, pi) => {
              if (/^https?:\/\//i.test(part)) {
                const cleanUrl = part.replace(/[),.;:]+$/, '')
                const trailing = part.slice(cleanUrl.length)
                return (
                  <span key={pi}>
                    <button
                      type="button"
                      onClick={() => window.hub.openExternal(cleanUrl)}
                      className="inline break-all font-medium text-link underline decoration-link/40 underline-offset-2 hover:decoration-link"
                    >
                      {cleanUrl}
                    </button>
                    {trailing}
                  </span>
                )
              }
              return <span key={pi}>{part}</span>
            })}
          </p>
        )
      })}
    </div>
  )
}

function LinkList({ links }: { links?: InboxLink[] }) {
  if (!links || links.length === 0) return null
  return (
    <div className="mt-4 border-t border-line pt-3.5">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">
        <Link2 size={12} /> Links ({links.length})
      </div>
      <div className="flex flex-wrap gap-1.5">
        {links.map((l) => (
          <button
            key={l.url}
            type="button"
            onClick={() => window.hub.openExternal(l.url)}
            title={l.url}
            className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-panel-2/70 px-2.5 py-1.5 text-xs font-medium text-fg transition hover:border-fg/25 hover:bg-panel-2 active:scale-95"
          >
            <ExternalLink size={11} className="shrink-0 text-link" />
            <span className="truncate">{l.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function InboxPage() {
  const { state, course, markRead } = useHub()
  const [tab, setTab] = useState<Tab>('important')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detailCache, setDetailCache] = useState<Record<string, InboxDetail>>({})
  const [loadingId, setLoadingId] = useState<string | null>(null)

  const emails: Entry[] = state.emails.map((e) => ({
    id: e.id,
    kind: 'email',
    who: e.fromName,
    where: e.from,
    title: e.subject,
    preview: e.preview,
    cachedBody: e.body,
    cachedLinks: e.links,
    time: e.receivedAt,
    courseId: e.courseId,
    tier: e.tier,
    societyTag: e.societyTag,
    url: e.url
  }))
  const slack: Entry[] = state.slack.map((s) => ({
    id: s.id,
    kind: 'slack',
    who: s.author,
    where: `${s.workspace} · ${s.channel}`,
    title: s.text.split('\n')[0] || s.text,
    preview: s.text,
    cachedBody: s.text,
    cachedLinks: s.links,
    cachedReplies: s.replies,
    replyCount: s.replyCount,
    time: s.postedAt,
    courseId: s.courseId,
    url: s.url
  }))
  const piazza: Entry[] = (state.piazza ?? []).map((p) => ({
    id: p.id,
    kind: 'piazza',
    who: p.instructor ? 'Instructor' : 'Piazza',
    where: `${p.className}${p.pinned ? ' · Pinned' : ''}`,
    title: p.subject,
    preview: p.snippet,
    cachedBody: p.body,
    cachedLinks: p.links,
    cachedReplies: p.replies,
    time: p.postedAt,
    courseId: p.courseId,
    url: p.url
  }))

  const priorityEmails = emails.filter((e) => (e.tier ? e.tier !== 'muted' : true))

  const importantIds = new Set([
    ...priorityEmails.map((e) => e.id),
    ...state.slack.filter((s) => s.mention).map((s) => s.id),
    ...(state.piazza ?? []).filter((p) => p.instructor || p.pinned).map((p) => p.id)
  ])

  const lists: Record<Tab, Entry[]> = {
    important: [...emails, ...slack, ...piazza].filter((e) => importantIds.has(e.id)),
    outlook: emails,
    piazza,
    slack
  }
  const list = [...lists[tab]].sort((a, b) => b.time.localeCompare(a.time))
  const unread = (t: Tab) => lists[t].filter((e) => !state.user.read[e.id]).length

  const selected = list.find((e) => e.id === selectedId) ?? null

  const openMessage = async (entry: Entry) => {
    setSelectedId(entry.id)
    markRead([entry.id])
    if (detailCache[entry.id]) return

    const needsFetch =
      (entry.kind === 'email' && !entry.cachedBody) ||
      (entry.kind === 'piazza' && !entry.cachedBody) ||
      (entry.kind === 'slack' && (!entry.cachedReplies || entry.replyCount))

    if (!needsFetch) return

    setLoadingId(entry.id)
    try {
      const detail = await window.hub.getInboxDetail(entry.kind, entry.id)
      setDetailCache((prev) => ({ ...prev, [entry.id]: detail }))
    } catch {
      /* fallback */
    } finally {
      setLoadingId((cur) => (cur === entry.id ? null : cur))
    }
  }

  useEffect(() => {
    if (selectedId && !list.some((e) => e.id === selectedId)) {
      setSelectedId(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  const tabs: { id: Tab; label: string; icon: ReactNode }[] = [
    { id: 'important', label: 'Important', icon: <Star size={13} /> },
    { id: 'outlook', label: 'Outlook', icon: <Mail size={13} /> },
    { id: 'piazza', label: 'Piazza', icon: <MessageSquare size={13} /> },
    { id: 'slack', label: 'Slack', icon: <Hash size={13} /> }
  ]

  const activeDetail: InboxDetail | null = selected
    ? detailCache[selected.id] ?? {
        body: selected.cachedBody || selected.preview,
        links: selected.cachedLinks,
        replies: selected.cachedReplies
      }
    : null

  const appNameFor = (kind: Entry['kind']) => (kind === 'email' ? 'Outlook' : kind === 'piazza' ? 'Piazza' : 'Slack')

  return (
    <>
      <PageHeader
        title="Inbox"
        actions={
          list.some((e) => !state.user.read[e.id]) && (
            <Button size="sm" onClick={() => markRead(list.map((e) => e.id))}>
              Mark all read
            </Button>
          )
        }
      />

      <div className="no-scrollbar -mx-4 mb-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {tabs.map((t) => {
          const uCount = unread(t.id)
          const totalCount = lists[t.id].length
          return (
            <Chip key={t.id} active={tab === t.id} onClick={() => setTab(t.id)}>
              {t.icon} {t.label}
              {uCount > 0 ? (
                <span className="font-semibold opacity-90 tabular-nums">{uCount}</span>
              ) : totalCount > 0 ? (
                <span className="opacity-55 tabular-nums">{totalCount}</span>
              ) : null}
            </Chip>
          )
        })}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left List */}
        <Card className={cn('overflow-hidden lg:col-span-5', selected && 'hidden lg:block')}>
          <div className="divide-y divide-line lg:max-h-[calc(100dvh-195px)] lg:overflow-y-auto">
            {list.map((e) => {
              const isUnread = !state.user.read[e.id]
              const isSelected = selected?.id === e.id
              return (
                <button
                  key={e.id}
                  onClick={() => openMessage(e)}
                  className={cn(
                    'flex w-full items-start gap-3 px-4 py-3 text-left transition-colors',
                    isSelected ? 'bg-panel-2' : 'hover:bg-panel-2/45'
                  )}
                >
                  <div className="pt-2">
                    <UnreadDot show={isUnread} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={cn('truncate text-xs', isUnread ? 'font-semibold text-fg' : 'text-muted')}>{e.who}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted">{feedTime(e.time)}</span>
                    </div>
                    <div className={cn('mt-0.5 truncate text-[13.5px] text-fg', isUnread && 'font-semibold')}>{e.title}</div>
                    {e.kind !== 'slack' && e.preview && (
                      <div className="mt-0.5 truncate text-xs text-muted">{e.preview}</div>
                    )}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {e.courseId && <CourseTag course={course(e.courseId)} />}
                      {e.societyTag && (
                        <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-fg/80">
                          {e.societyTag}
                        </span>
                      )}
                      {!e.courseId && e.tier === 'campus' && (
                        <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">
                          Campus
                        </span>
                      )}
                      {e.where && <span className="truncate text-[11px] text-muted">{e.where}</span>}
                    </div>
                  </div>
                </button>
              )
            })}
            {list.length === 0 && <EmptyState icon={<InboxIcon size={18} />} title="Nothing here" />}
          </div>
        </Card>

        {/* Right Full Reader */}
        <Card className={cn('lg:col-span-7', !selected && 'hidden lg:flex lg:items-center lg:justify-center')}>
          {selected && activeDetail ? (
            <div className="flex h-full flex-col lg:max-h-[calc(100dvh-195px)]">
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5 lg:hidden">
                <button
                  onClick={() => setSelectedId(null)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-fg"
                >
                  <ArrowLeft size={15} /> Back
                </button>
                <span className="text-[11px] text-muted">{appNameFor(selected.kind)}</span>
              </div>

              <div className="border-b border-line px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <CourseTag course={course(selected.courseId)} />
                  <span className="text-xs text-muted">{appNameFor(selected.kind)}</span>
                  <span className="ml-auto text-xs text-muted">{feedTime(selected.time)}</span>
                </div>
                <h2 className="selectable mt-1.5 text-base leading-snug font-semibold text-fg sm:text-lg">{selected.title}</h2>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                  <span className="selectable">
                    <b className="font-medium text-fg">{selected.who}</b>
                    {selected.where ? ` · ${selected.where}` : ''}
                  </span>
                  {selected.url && (
                    <button
                      onClick={() => window.hub.openExternal(selected.url!)}
                      className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-fg"
                    >
                      <ExternalLink size={11} /> Original
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4">
                {loadingId === selected.id && (
                  <div className="mb-3 inline-flex items-center gap-2 rounded-lg bg-panel-2 px-3 py-1.5 text-xs text-muted">
                    <Loader2 size={13} className="spin text-fg" />
                    Loading full {selected.kind === 'email' ? 'email' : selected.kind === 'piazza' ? 'post & answers' : 'thread'}…
                  </div>
                )}

                <RichText text={activeDetail.body || selected.preview || '(Empty message)'} />
                <LinkList links={activeDetail.links} />

                {activeDetail.replies && activeDetail.replies.length > 0 && (
                  <div className="mt-5 space-y-3 border-t border-line pt-4">
                    <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">
                      {selected.kind === 'piazza'
                        ? `Answers & Follow-ups (${activeDetail.replies.length})`
                        : `Replies (${activeDetail.replies.length})`}
                    </div>
                    {activeDetail.replies.map((rep, idx) => (
                      <div
                        key={idx}
                        className={cn(
                          'rounded-xl border p-3.5',
                          rep.role === 'Instructor' ? 'border-ok/30 bg-ok/5' : 'border-line bg-panel-2/40'
                        )}
                      >
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span className={cn('text-xs font-semibold', rep.role === 'Instructor' ? 'text-ok' : 'text-fg')}>
                            {rep.author}
                          </span>
                          {rep.postedAt && <span className="text-[11px] text-muted">{feedTime(rep.postedAt)}</span>}
                        </div>
                        <RichText text={rep.body} />
                        <LinkList links={rep.links} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <EmptyState
              icon={<Mail size={18} />}
              title="Select a message"
              hint="Read full Outlook emails, Piazza answers, and Slack threads right here."
            />
          )}
        </Card>
      </div>
    </>
  )
}
