import { useState, type ReactNode } from 'react'
import {
  BellRing,
  BookOpen,
  Calendar,
  Database,
  Hash,
  Mail,
  MessageSquare,
  Monitor,
  Moon,
  Palette,
  Plug,
  School,
  Sun,
  User
} from 'lucide-react'
import type { SourceId, ThemeMode } from '@shared/types'
import { useHub } from '@/store'
import { Button, Card, Chip, PageHeader, Toggle } from '@/components/ui'
import { cn, relative } from '@/lib/utils'

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 px-5 py-4">
      <div>
        <div className="text-sm font-medium">{title}</div>
        {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <div className="flex items-center gap-2 px-5 pt-4 pb-3">
        <span className="text-muted">{icon}</span>
        <h2 className="font-serif text-[15px] font-semibold">{title}</h2>
      </div>
      <div className="divide-y divide-line border-t border-line">{children}</div>
    </Card>
  )
}

const SOURCE_META: Record<string, { icon: ReactNode; desc: string }> = {
  lms: { icon: <BookOpen size={18} />, desc: 'Courses, assignments, deadlines, grades and announcements (Sakai)' },
  piazza: { icon: <MessageSquare size={18} />, desc: 'Course Q&A, instructor notes and pinned posts' },
  outlook: { icon: <Mail size={18} />, desc: 'Important emails and your Outlook calendar' },
  slack: { icon: <Hash size={18} />, desc: 'Mentions, DMs and course channels' },
  zambeel: { icon: <School size={18} />, desc: 'Class timetable and exam schedule' }
}

const REMINDER_OPTIONS = [1, 3, 6, 12, 24, 48, 72]

export function SettingsPage() {
  const { state, updateSettings, clearSampleData, loadSampleData, connect, loginLmsWithCredentials, disconnect, setLmsCalendarLink } = useHub()
  const s = state.settings
  const [name, setName] = useState(s.userName)
  const [tested, setTested] = useState(false)
  const [busyId, setBusyId] = useState<SourceId | null>(null)
  const [calInputOpen, setCalInputOpen] = useState(false)
  const [calUrl, setCalUrl] = useState('')
  const [calErr, setCalErr] = useState<string | null>(null)
  const [lmsLoginOpen, setLmsLoginOpen] = useState(false)
  const [lmsUser, setLmsUser] = useState('')
  const [lmsPass, setLmsPass] = useState('')
  const [lmsErr, setLmsErr] = useState<string | null>(null)

  const toggleReminder = (h: number) => {
    const set = new Set(s.notifyHoursBefore)
    if (set.has(h)) set.delete(h)
    else set.add(h)
    updateSettings({ notifyHoursBefore: Array.from(set).sort((a, b) => b - a) })
  }

  const handleConnect = async (id: SourceId) => {
    setBusyId(id)
    try {
      await connect(id)
    } finally {
      setBusyId(null)
    }
  }

  const handleDisconnect = async (id: SourceId) => {
    setBusyId(id)
    try {
      await disconnect(id)
    } finally {
      setBusyId(null)
    }
  }

  const saveCalUrl = async () => {
    setCalErr(null)
    setBusyId('lms')
    try {
      await setLmsCalendarLink(calUrl)
      setCalInputOpen(false)
      setCalUrl('')
    } catch (err) {
      setCalErr(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const submitLmsCredentials = async () => {
    setLmsErr(null)
    setBusyId('lms')
    try {
      await loginLmsWithCredentials(lmsUser, lmsPass)
      setLmsLoginOpen(false)
      setLmsPass('')
    } catch (err) {
      setLmsErr(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <PageHeader title="Settings" />
      <div className="space-y-6">
        <Section title="Connections" icon={<Plug size={15} />}>
          {state.sources.map((src) => {
            const meta = SOURCE_META[src.id as SourceId]
            const busy = busyId === src.id
            return (
              <div key={src.id} className="px-5 py-4">
                <div className="flex items-start gap-4">
                  <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-panel-2 text-muted">
                    {meta?.icon}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{src.label}</span>
                      {src.connected && (
                        <span className="rounded-full bg-ok/15 px-2 py-0.5 text-[11px] font-medium text-ok">Connected</span>
                      )}
                      {src.account && <span className="text-xs text-muted">· {src.account}</span>}
                    </div>
                    <div className="mt-0.5 text-xs text-muted">{meta?.desc}</div>
                    {src.lastSync && <div className="mt-1 text-[11px] text-muted">Last synced {relative(src.lastSync)}</div>}
                    {src.lastError && <div className="mt-1 text-xs text-danger">{src.lastError}</div>}
                    {src.log && src.log.length > 0 && (
                      <details className="mt-1.5 text-[11px] text-muted">
                        <summary className="cursor-pointer hover:text-fg">Sync details</summary>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">
                          {src.log.map((line, idx) => (
                            <li key={idx}>{line}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {src.id === 'lms' && (
                      <div className="mt-2.5 space-y-2">
                        {lmsLoginOpen && (
                          <div className="space-y-2 rounded-lg border border-line bg-panel-2/60 p-3">
                            <div className="text-xs text-muted">
                              Sign in with your LUMS ID and password (stored encrypted on this laptop via Windows Credential Protection):
                            </div>
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <input
                                className="selectable h-8 rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-accent"
                                placeholder="LUMS ID / Username (e.g. 28100xxx)"
                                value={lmsUser}
                                onChange={(e) => setLmsUser(e.target.value)}
                              />
                              <input
                                type="password"
                                className="selectable h-8 rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-accent"
                                placeholder="Password"
                                value={lmsPass}
                                onChange={(e) => setLmsPass(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && submitLmsCredentials()}
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button size="sm" variant="primary" onClick={submitLmsCredentials} disabled={busy}>
                                {busy ? 'Signing in…' : 'Sign in & Sync'}
                              </Button>
                              <Button size="sm" onClick={() => handleConnect('lms')} disabled={busy}>
                                Or sign in via browser window
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setLmsLoginOpen(false)}>
                                Cancel
                              </Button>
                            </div>
                            {lmsErr && <div className="text-xs text-danger">{lmsErr}</div>}
                          </div>
                        )}
                        {!calInputOpen ? (
                          <button
                            onClick={() => setCalInputOpen(true)}
                            className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-fg"
                          >
                            <Calendar size={12} />
                            {src.hasCalendarLink ? 'Backup calendar link saved · Change or remove' : 'Optional: add LMS calendar export link (.ics)'}
                          </button>
                        ) : (
                          <div className="mt-1 space-y-2 rounded-lg border border-line bg-panel-2/60 p-3">
                            <div className="text-xs text-muted">
                              In LMS, open <b>Calendar → Publish (private)</b> and paste the <code>.ics</code> link below:
                            </div>
                            <div className="flex gap-2">
                              <input
                                className="selectable h-8 flex-1 rounded-lg border border-line bg-panel px-2.5 text-xs outline-none focus:border-accent"
                                placeholder="https://lms.lums.edu.pk/..."
                                value={calUrl}
                                onChange={(e) => setCalUrl(e.target.value)}
                              />
                              <Button size="sm" variant="primary" onClick={saveCalUrl} disabled={busy}>
                                {calUrl.trim() ? 'Save' : 'Clear'}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setCalInputOpen(false)}>
                                Cancel
                              </Button>
                            </div>
                            {calErr && <div className="text-xs text-danger">{calErr}</div>}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {src.canConnect ? (
                      src.connected ? (
                        <>
                          <Button
                            size="sm"
                            onClick={() => (src.id === 'lms' ? setLmsLoginOpen((o) => !o) : handleConnect(src.id))}
                            disabled={busy}
                          >
                            {busy ? 'Syncing…' : 'Sign in again'}
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => handleDisconnect(src.id)} disabled={busy}>
                            Disconnect
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => (src.id === 'lms' ? setLmsLoginOpen((o) => !o) : handleConnect(src.id))}
                          disabled={busy}
                        >
                          {busy ? 'Working…' : 'Sign in'}
                        </Button>
                      )
                    ) : (
                      <span className="rounded-full bg-panel-2 px-2.5 py-1 text-xs text-muted">
                        {src.comingInPhase ? `Coming in Phase ${src.comingInPhase}` : 'Not connected'}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </Section>

        <Section title="Profile" icon={<User size={15} />}>
          <Row title="Your name" hint="Used for the greeting on the Today page">
            <input
              className="selectable h-9 w-56 rounded-lg border border-line bg-panel-2 px-3 text-sm outline-none focus:border-accent"
              placeholder="e.g. Ahmed Khan"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name !== s.userName && updateSettings({ userName: name })}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </Row>
        </Section>

        <Section title="Appearance" icon={<Palette size={15} />}>
          <Row title="Theme">
            <div className="flex gap-1 rounded-lg border border-line bg-panel-2 p-1">
              {(
                [
                  ['dark', <Moon size={14} key="d" />, 'Dark'],
                  ['light', <Sun size={14} key="l" />, 'Light'],
                  ['system', <Monitor size={14} key="s" />, 'System']
                ] as [ThemeMode, ReactNode, string][]
              ).map(([mode, icon, label]) => (
                <button
                  key={mode}
                  onClick={() => updateSettings({ theme: mode })}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition',
                    s.theme === mode ? 'bg-panel text-fg shadow-sm' : 'text-muted hover:text-fg'
                  )}
                >
                  {icon}
                  {label}
                </button>
              ))}
            </div>
          </Row>
        </Section>

        <Section title="Notifications" icon={<BellRing size={15} />}>
          <Row title="Deadline reminders" hint="Windows notifications before something is due">
            <Toggle checked={s.notificationsEnabled} onChange={(v) => updateSettings({ notificationsEnabled: v })} />
          </Row>
          <div className={cn('px-5 py-4', !s.notificationsEnabled && 'pointer-events-none opacity-50')}>
            <div className="text-sm font-medium">Remind me before a deadline</div>
            <div className="mt-3 flex flex-wrap gap-2">
              {REMINDER_OPTIONS.map((h) => (
                <Chip key={h} active={s.notifyHoursBefore.includes(h)} onClick={() => toggleReminder(h)}>
                  {h < 24 ? `${h} hour${h === 1 ? '' : 's'}` : `${h / 24} day${h === 24 ? '' : 's'}`}
                </Chip>
              ))}
            </div>
          </div>
          <Row title="Test notification" hint="Check that Windows is showing LUMS Hub notifications">
            <Button
              size="sm"
              onClick={() => {
                window.hub.testNotification()
                setTested(true)
              }}
            >
              {tested ? 'Sent ✓' : 'Send test'}
            </Button>
          </Row>
        </Section>

        <Section title="App" icon={<Monitor size={15} />}>
          <Row title="Keep running in the system tray" hint="Closing the window keeps LUMS Hub running so reminders still show up">
            <Toggle checked={s.minimizeToTray} onChange={(v) => updateSettings({ minimizeToTray: v })} />
          </Row>
          <Row title="Sync every" hint="How often to check your platforms for new stuff">
            <select
              className="h-9 rounded-lg border border-line bg-panel-2 px-3 text-sm outline-none"
              value={s.syncIntervalMin}
              onChange={(e) => updateSettings({ syncIntervalMin: Number(e.target.value) })}
            >
              {[5, 10, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </Row>
        </Section>

        <Section title="Data" icon={<Database size={15} />}>
          <Row
            title="Sample data"
            hint={state.usingSampleData ? 'Example courses and deadlines are being shown. Remove them once your real accounts are connected.' : 'Load example data to try out the app.'}
          >
            {state.usingSampleData ? (
              <Button variant="danger" size="sm" onClick={clearSampleData}>
                Remove sample data
              </Button>
            ) : (
              <Button size="sm" onClick={loadSampleData}>
                Load sample data
              </Button>
            )}
          </Row>
          <Row title="Privacy" hint="Everything is stored only on this computer, in your Windows user profile. Nothing is sent to any server apart from LUMS's own platforms.">
            <span className="text-xs text-ok">Local only</span>
          </Row>
        </Section>

        <p className="pb-4 text-center text-[11px] text-muted">LUMS Hub v0.2.0 · Phase 2 · Not an official LUMS app</p>
      </div>
    </>
  )
}
