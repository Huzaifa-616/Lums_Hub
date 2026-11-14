import { useState, type ReactNode } from 'react'
import { AtSign, ExternalLink, Hash, Inbox, Mail, Star } from 'lucide-react'
import { useHub } from '@/store'
import { Button, Card, Chip, CourseTag, EmptyState, PageHeader, UnreadDot } from '@/components/ui'
import { cn, feedTime } from '@/lib/utils'

type Tab = 'important' | 'emails' | 'mentions' | 'slack'

interface Entry {
  id: string
  kind: 'email' | 'slack'
  who: string
  where?: string
  title: string
  body: string
  time: string
  courseId?: string
  url?: string
}

export function InboxPage() {
  const { state, course, markRead } = useHub()
  const [tab, setTab] = useState<Tab>('important')
  const [openId, setOpenId] = useState<string | null>(null)

  const emails: Entry[] = state.emails.map((e) => ({
    id: e.id,
    kind: 'email',
    who: e.fromName,
    where: e.from,
    title: e.subject,
    body: e.preview,
    time: e.receivedAt,
    courseId: e.courseId,
    url: e.url
  }))
  const slack: Entry[] = state.slack.map((s) => ({
    id: s.id,
    kind: 'slack',
    who: s.author,
    where: `${s.workspace} · ${s.channel}`,
    title: s.text,
    body: s.text,
    time: s.postedAt,
    courseId: s.courseId,
    url: s.url
  }))

  const importantIds = new Set([...state.emails.filter((e) => e.important).map((e) => e.id), ...state.slack.filter((s) => s.mention).map((s) => s.id)])
  const mentionIds = new Set(state.slack.filter((s) => s.mention).map((s) => s.id))

  const lists: Record<Tab, Entry[]> = {
    important: [...emails, ...slack].filter((e) => importantIds.has(e.id)),
    emails,
    mentions: slack.filter((s) => mentionIds.has(s.id)),
    slack
  }
  const list = [...lists[tab]].sort((a, b) => b.time.localeCompare(a.time))
  const unread = (t: Tab) => lists[t].filter((e) => !state.user.read[e.id]).length

  const tabs: { id: Tab; label: string; icon: ReactNode }[] = [
    { id: 'important', label: 'Important', icon: <Star size={13} /> },
    { id: 'emails', label: 'All emails', icon: <Mail size={13} /> },
    { id: 'mentions', label: 'Slack mentions', icon: <AtSign size={13} /> },
    { id: 'slack', label: 'All Slack', icon: <Hash size={13} /> }
  ]

  return (
    <>
      <PageHeader
        title="Inbox"
        subtitle="Outlook and Slack together. Important means emails from instructors and university offices, plus Slack messages that mention you."
        actions={
          list.some((e) => !state.user.read[e.id]) && (
            <Button size="sm" onClick={() => markRead(list.map((e) => e.id))}>
              Mark all as read
            </Button>
          )
        }
      />
      <div className="mb-5 flex flex-wrap gap-2">
        {tabs.map((t) => (
          <Chip key={t.id} active={tab === t.id} onClick={() => setTab(t.id)}>
            {t.icon} {t.label}
            {unread(t.id) > 0 && <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold text-accent-fg">{unread(t.id)}</span>}
          </Chip>
        ))}
      </div>

      <Card>
        <div className="divide-y divide-line">
          {list.map((e) => {
            const isUnread = !state.user.read[e.id]
            const isOpen = openId === e.id
            return (
              <div key={e.id} className={cn('transition', isOpen && 'bg-panel-2/50')}>
                <button
                  className="flex w-full items-start gap-3 px-5 py-3.5 text-left hover:bg-panel-2/60"
                  onClick={() => {
                    setOpenId(isOpen ? null : e.id)
                    markRead([e.id])
                  }}
                >
                  <div className="pt-1.5">
                    <UnreadDot show={isUnread} />
                  </div>
                  <div
                    className={cn(
                      'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                      e.kind === 'email' ? 'bg-sky-500/12 text-sky-500' : 'bg-fuchsia-500/12 text-fuchsia-500'
                    )}
                  >
                    {e.kind === 'email' ? <Mail size={15} /> : <Hash size={15} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={cn('truncate text-sm', isUnread ? 'font-semibold' : 'text-muted')}>{e.who}</span>
                      {e.where && <span className="truncate text-[11px] text-muted">{e.where}</span>}
                      <span className="ml-auto shrink-0 text-[11px] text-muted">{feedTime(e.time)}</span>
                    </div>
                    <div className={cn('mt-0.5 text-sm', !isOpen && 'truncate', isUnread && 'font-medium')}>{e.title}</div>
                    {e.kind === 'email' && !isOpen && <div className="mt-0.5 truncate text-xs text-muted">{e.body}</div>}
                    {e.courseId && <CourseTag course={course(e.courseId)} className="mt-1.5" />}
                  </div>
                </button>
                {isOpen && (
                  <div className="animate-in px-5 pb-4 pl-[76px]">
                    {e.kind === 'email' && <p className="selectable text-sm leading-relaxed text-muted">{e.body}</p>}
                    <div className="mt-3">
                      {e.url ? (
                        <Button size="sm" onClick={() => window.hub.openExternal(e.url!)}>
                          <ExternalLink size={13} /> Open in {e.kind === 'email' ? 'Outlook' : 'Slack'}
                        </Button>
                      ) : (
                        <span className="text-[11px] text-muted">The full message will open in {e.kind === 'email' ? 'Outlook' : 'Slack'} once connected.</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          {list.length === 0 && <EmptyState icon={<Inbox size={20} />} title="Nothing here" hint="You're all caught up." />}
        </div>
      </Card>
    </>
  )
}
