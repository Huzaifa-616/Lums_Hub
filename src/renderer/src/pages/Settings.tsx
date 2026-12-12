import { useState, type ReactNode } from 'react'
import {
  BellRing,
  BookOpen,
  Calendar,
  Download,
  Hash,
  Loader2,
  Mail,
  MessageSquare,
  Monitor,
  Moon,
  Palette,
  Plug,
  RefreshCw,
  School,
  Smartphone,
  Sun
} from 'lucide-react'
import type { SourceId, ThemeMode } from '@shared/types'
import { THEME_SPECS } from '@shared/themes'
import { useHub } from '@/store'
import { Button, Card, Chip, PageHeader, Toggle } from '@/components/ui'
import { ConnectSheet } from '@/components/ConnectSheet'
import { cn, relative } from '@/lib/utils'
import { isAndroidMobileRuntime, isIosMobileRuntime } from '@/mobile/androidHub'

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:px-5">
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium text-fg">{title}</div>
        {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-2.5 sm:px-5">
        <span className="text-muted">{icon}</span>
        <h2 className="text-[13px] font-semibold tracking-tight text-fg">{title}</h2>
      </div>
      <div className="divide-y divide-line border-t border-line">{children}</div>
    </Card>
  )
}

const SOURCE_META: Record<string, { icon: ReactNode; desc: string }> = {
  lms: { icon: <BookOpen size={16} />, desc: 'Courses, deadlines, files, grades & announcements' },
  piazza: { icon: <MessageSquare size={16} />, desc: 'Course Q&A and instructor answers' },
  outlook: { icon: <Mail size={16} />, desc: 'LUMS Microsoft 365 emails' },
  slack: { icon: <Hash size={16} />, desc: 'Course workspaces, mentions & DMs' },
  zambeel: { icon: <School size={16} />, desc: 'Courses, official grades, GPA, exam schedule & timetable' }
}

const REMINDER_OPTIONS = [1, 3, 6, 12, 24, 48]

export function SettingsPage() {
  const {
    state,
    updateSettings,
    connect,
    disconnect,
    appVersion,
    updateInfo,
    updatingApp,
    updateProgress,
    updateStatusMsg,
    checkForUpdates,
    triggerAppUpdate
  } = useHub()
  const s = state.settings
  const [busyId, setBusyId] = useState<SourceId | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [connectSheet, setConnectSheet] = useState<'lms' | 'zambeel' | 'piazza' | 'slack' | null>(null)
  const [usbBusy, setUsbBusy] = useState(false)
  const [usbStatus, setUsbStatus] = useState<{ ok: boolean; message: string } | null>(null)
  const isAndroid = isAndroidMobileRuntime()
  const isIos = isIosMobileRuntime()
  const isMobile = isAndroid || isIos
  const isMacDesktop = typeof window !== 'undefined' && window.hubPlatform === 'darwin'
  const isOwnerDesktop =
    !isMobile && state.sources.some((src) => src.connected && /\b30100471\b/.test(src.account ?? ''))

  const toggleReminder = (h: number) => {
    const set = new Set(s.notifyHoursBefore)
    if (set.has(h)) set.delete(h)
    else set.add(h)
    updateSettings({ notifyHoursBefore: Array.from(set).sort((a, b) => b - a) })
  }

  const handleAction = async (id: SourceId) => {
    if (id === 'lms' || id === 'zambeel' || id === 'piazza') {
      setConnectSheet(id)
      return
    }
    if (id === 'slack' && isMobile) {
      setConnectSheet('slack')
      return
    }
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

  const handleUsbSync = async (cleanOnly = false) => {
    setUsbBusy(true)
    setUsbStatus(null)
    try {
      const res = await window.hub.syncToUsbPhone(cleanOnly)
      setUsbStatus(res)
    } finally {
      setUsbBusy(false)
    }
  }

  return (
    <>
      <PageHeader title="Settings" />
      <div className="space-y-5">
        <Section title="Accounts" icon={<Plug size={14} />}>
          {state.sources.map((src) => {
            const meta = SOURCE_META[src.id as SourceId]
            const busy = busyId === src.id
            return (
              <div key={src.id} className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-panel-2 text-fg">
                      {meta?.icon}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13.5px] font-semibold text-fg">{src.label}</span>
                        {src.connected && (
                          <span className="rounded-md bg-ok/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-ok">
                            Connected
                          </span>
                        )}
                        {src.account && <span className="truncate text-xs text-muted">· {src.account}</span>}
                      </div>
                      <div className="mt-0.5 text-xs text-muted">{meta?.desc}</div>
                      {src.lastSync && <div className="mt-0.5 text-[11px] text-muted">Synced {relative(src.lastSync)}</div>}
                      {src.lastError && <div className="mt-1 text-xs text-danger">{src.lastError}</div>}
                      {src.id === 'zambeel' && state.sessions.length > 0 && (
                        <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-muted">
                          <Calendar size={11} /> {state.sessions.length} weekly slots
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 pl-12 sm:pl-0">
                    {src.connected ? (
                      <>
                        <Button size="sm" onClick={() => handleAction(src.id)} disabled={busy}>
                          {busy ? 'Syncing…' : 'Reconnect'}
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => handleDisconnect(src.id)} disabled={busy}>
                          Disconnect
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="primary" onClick={() => handleAction(src.id)} disabled={busy}>
                        {busy ? (
                          <>
                            <Loader2 size={13} className="spin" /> Signing in…
                          </>
                        ) : (
                          'Connect'
                        )}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </Section>

        {isOwnerDesktop && (
          <Section title="Android Phone (Wired USB · Owner Only)" icon={<Smartphone size={14} />}>
            <div className="px-4 py-4 sm:px-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-fg">Install &amp; Transfer Setup via USB</div>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted">
                    Plug in your Android phone with USB Debugging enabled to install LUMS Hub and transfer your courses, grades, timetable, deadlines, and LMS/Piazza/Slack sessions in one click — no typing passwords on your phone.
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button variant="default" size="sm" onClick={() => handleUsbSync(true)} disabled={usbBusy}>
                    Install Clean App Only
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => handleUsbSync(false)} disabled={usbBusy}>
                    {usbBusy ? (
                      <>
                        <Loader2 size={13} className="spin" /> Transferring…
                      </>
                    ) : (
                      'Sync My Account'
                    )}
                  </Button>
                </div>
              </div>
              {usbStatus && (
                <div
                  className={cn(
                    'mt-3 rounded-xl border px-3 py-2 text-xs',
                    usbStatus.ok ? 'border-ok/30 bg-ok/8 text-ok' : 'border-danger/30 bg-danger/8 text-danger'
                  )}
                >
                  {usbStatus.message}
                </div>
              )}
            </div>
          </Section>
        )}

        <Section title="Appearance" icon={<Palette size={14} />}>
          <div className="p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <div className="text-[13.5px] font-medium text-fg">Theme</div>
                <div className="mt-0.5 text-xs text-muted">Choose a color palette across desktop, phone &amp; tablet</div>
              </div>
              <button
                onClick={() => updateSettings({ theme: 'system' })}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition',
                  s.theme === 'system'
                    ? 'border-fg bg-accent text-accent-fg shadow-2xs'
                    : 'border-line bg-panel-2 text-muted hover:text-fg'
                )}
              >
                <Monitor size={12} /> Auto (System)
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
              {(Object.keys(THEME_SPECS) as Exclude<ThemeMode, 'system'>[]).map((id) => {
                const spec = THEME_SPECS[id]
                const active = s.theme === id
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => updateSettings({ theme: id })}
                    className={cn(
                      'group flex flex-col rounded-xl border p-2.5 text-left transition',
                      active
                        ? 'border-fg bg-panel ring-1 ring-fg shadow-xs'
                        : 'border-line bg-panel-2/45 hover:border-fg/35 hover:bg-panel'
                    )}
                  >
                    {/* Mini visual UI swatch */}
                    <div
                      className="mb-2 flex h-11 w-full items-center justify-between rounded-lg border border-black/10 p-2"
                      style={{ backgroundColor: spec.bg }}
                    >
                      <div
                        className="flex h-full w-3/4 flex-col justify-between rounded-md p-1.5"
                        style={{ backgroundColor: spec.panel }}
                      >
                        <span
                          className="h-1.5 w-8 rounded-full opacity-85"
                          style={{ backgroundColor: spec.symbolColor }}
                        />
                        <span
                          className="h-1.5 w-5 rounded-full opacity-40"
                          style={{ backgroundColor: spec.symbolColor }}
                        />
                      </div>
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-full shadow-2xs"
                        style={{ backgroundColor: spec.accent }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-fg">{spec.label}</span>
                      {spec.isDark ? (
                        <Moon size={11} className="text-muted" />
                      ) : (
                        <Sun size={11} className="text-muted" />
                      )}
                    </div>
                    <span className="mt-0.5 truncate text-[10.5px] text-muted">{spec.subtitle}</span>
                  </button>
                )
              })}
            </div>
          </div>
          {!isAndroid && (
            <Row
              title="Interface zoom"
              hint={`Shortcuts: ${isMacDesktop ? '⌘+ / ⌘- / ⌘0' : 'Ctrl = · Ctrl - · Ctrl 0'}`}
            >
              <div className="inline-flex items-center gap-1.5">
                <Button
                  size="sm"
                  onClick={() => updateSettings({ uiZoom: Math.max(70, (s.uiZoom || 100) - 10) })}
                  className="h-7 w-7 px-0"
                >
                  -
                </Button>
                <span className="w-11 text-center text-xs font-semibold text-fg tabular-nums">{s.uiZoom || 100}%</span>
                <Button
                  size="sm"
                  onClick={() => updateSettings({ uiZoom: Math.min(160, (s.uiZoom || 100) + 10) })}
                  className="h-7 w-7 px-0"
                >
                  +
                </Button>
                {(s.uiZoom || 100) !== 100 && (
                  <Button size="sm" variant="ghost" onClick={() => updateSettings({ uiZoom: 100 })} className="h-7 px-2 text-xs">
                    Reset
                  </Button>
                )}
              </div>
            </Row>
          )}
        </Section>

        {isAndroid ? (
          <Section title="Sync & Background" icon={<RefreshCw size={14} />}>
            <Row
              title="Sync when opening app"
              hint="Automatically sync once on launch, then stop until you tap Sync"
            >
              <Toggle
                checked={s.mobileAutoSyncOnOpen !== false}
                onChange={(v) => updateSettings({ mobileAutoSyncOnOpen: v })}
              />
            </Row>
            <Row
              title="Background running & auto-sync"
              hint={
                isIos
                  ? 'Uses iOS Background App Refresh to check LMS deadlines, shifts & announcements automatically'
                  : 'Keeps a lightweight background sync service running (like the laptop system tray) so Android never kills auto-sync'
              }
            >
              <Toggle
                checked={s.mobileBackgroundSync !== false}
                onChange={(v) => updateSettings({ mobileBackgroundSync: v })}
              />
            </Row>
            {s.mobileBackgroundSync !== false && (
              <Row title="Auto-sync interval">
                <select
                  className="h-8 rounded-lg border border-line bg-panel-2 px-2.5 text-xs font-medium text-fg outline-none"
                  value={s.syncIntervalMin}
                  onChange={(e) => updateSettings({ syncIntervalMin: Number(e.target.value) })}
                >
                  {[5, 10, 15, 30, 60].map((m) => (
                    <option key={m} value={m}>
                      Every {m}m
                    </option>
                  ))}
                </select>
              </Row>
            )}
          </Section>
        ) : (
          <Section title="Reminders & Background" icon={<BellRing size={14} />}>
            <Row title="Deadline reminders" hint="Desktop notifications before deadlines">
              <Toggle checked={s.notificationsEnabled} onChange={(v) => updateSettings({ notificationsEnabled: v })} />
            </Row>
            <div className={cn('px-4 py-3.5 sm:px-5', !s.notificationsEnabled && 'pointer-events-none opacity-50')}>
              <div className="text-xs font-medium text-muted">Remind me ahead of time</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {REMINDER_OPTIONS.map((h) => (
                  <Chip key={h} active={s.notifyHoursBefore.includes(h)} onClick={() => toggleReminder(h)}>
                    {h < 24 ? `${h}h` : `${h / 24}d`}
                  </Chip>
                ))}
              </div>
            </div>
            <Row title={isMacDesktop ? 'Keep running in menu bar' : 'Keep running in system tray'}>
              <Toggle checked={s.minimizeToTray} onChange={(v) => updateSettings({ minimizeToTray: v })} />
            </Row>
            <Row title={isMacDesktop ? 'Launch at Mac login' : 'Launch on Windows startup'}>
              <Toggle checked={!!s.launchAtLogin} onChange={(v) => updateSettings({ launchAtLogin: v })} />
            </Row>
            <Row title="Auto-sync interval">
              <select
                className="h-8 rounded-lg border border-line bg-panel-2 px-2.5 text-xs font-medium text-fg outline-none"
                value={s.syncIntervalMin}
                onChange={(e) => updateSettings({ syncIntervalMin: Number(e.target.value) })}
              >
                {[5, 10, 15, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    Every {m}m
                  </option>
                ))}
              </select>
            </Row>
          </Section>
        )}

        <Section title="Software Update" icon={<Download size={14} />}>
          <Row
            title={
              updateInfo?.hasUpdate
                ? `LUMS Hub v${updateInfo.latestVersion} is available`
                : `LUMS Hub v${appVersion}`
            }
            hint={
              updateProgress
                ? updateProgress.stage
                : updateStatusMsg ||
                  (updateInfo?.hasUpdate
                    ? '1-click update — all your accounts, courses & settings stay saved'
                    : 'Automatic update notifications are enabled')
            }
          >
            {updateInfo?.hasUpdate ? (
              <Button size="sm" variant="primary" disabled={updatingApp} onClick={triggerAppUpdate}>
                {updatingApp ? (
                  <>
                    <Loader2 size={13} className="spin" /> {updateProgress?.percent ?? 0}%
                  </>
                ) : (
                  'Update now'
                )}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="default"
                disabled={checkingUpdate}
                onClick={async () => {
                  setCheckingUpdate(true)
                  try {
                    await checkForUpdates(false)
                  } finally {
                    setCheckingUpdate(false)
                  }
                }}
              >
                {checkingUpdate ? (
                  <>
                    <Loader2 size={13} className="spin" /> Checking…
                  </>
                ) : (
                  'Check for updates'
                )}
              </Button>
            )}
          </Row>
        </Section>

        <p className="pb-2 text-center text-[11px] text-muted">LUMS Hub v{appVersion} · Local only</p>
      </div>

      {connectSheet && <ConnectSheet source={connectSheet} onClose={() => setConnectSheet(null)} />}
    </>
  )
}
