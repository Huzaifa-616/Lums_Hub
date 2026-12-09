import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  AppState,
  ClassSession,
  Course,
  GradeStatOverride,
  NewTodo,
  ProseReviewPatch,
  Settings,
  SourceId,
  ThemeMode
} from '@shared/types'
import { resolveThemeSpec } from '@shared/themes'
import { APP_VERSION, type UpdateInfo } from '@shared/updater'
import { initAndroidHubIfNeeded, isAndroidMobileRuntime, syncAndroidSystemBars } from '@/mobile/androidHub'

initAndroidHubIfNeeded()

export type Route =
  | '/today'
  | '/deadlines'
  | '/calendar'
  | '/courses'
  | '/grades'
  | '/inbox'
  | '/settings'
  | `/courses/${string}`

interface HubContextValue {
  state: AppState
  route: Route
  navigate(route: Route): void
  syncing: boolean
  sync(): Promise<void>
  setDone(id: string, done: boolean): void
  markRead(ids: string[]): void
  addTodo(todo: NewTodo): void
  deleteTodo(id: string): void
  updateSettings(patch: Partial<Settings>): void
  connect(id: SourceId): Promise<void>
  loginLmsWithCredentials(username: string, password: string): Promise<void>
  loginZambeelWithCredentials(username: string, password: string): Promise<void>
  loginPiazzaWithCredentials(email: string, password: string): Promise<void>
  reviewProseItem(itemId: string, action: 'confirm' | 'dismiss' | 'edit', patch?: ProseReviewPatch): Promise<void>
  setGradeStats(gradeId: string, stats: GradeStatOverride | null): Promise<void>
  disconnect(id: SourceId): Promise<void>
  addClassSessions(sessions: Omit<ClassSession, 'id'>[]): Promise<void>
  deleteClassSession(sessionId: string): Promise<void>
  course(id?: string): Course | undefined
  isDark: boolean
  toggleTheme(): void
  appVersion: string
  updateInfo: UpdateInfo | null
  updatingApp: boolean
  updateProgress: { percent: number; stage: string } | null
  updateStatusMsg: string | null
  checkForUpdates(silent?: boolean): Promise<UpdateInfo>
  triggerAppUpdate(): Promise<void>
}

const HubContext = createContext<HubContextValue | null>(null)

const RESUME_SYNC_COOLDOWN_MS = 2 * 60_000

export function HubProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null)
  const [route, setRoute] = useState<Route>('/today')
  const [syncing, setSyncing] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [updatingApp, setUpdatingApp] = useState(false)
  const [updateProgress, setUpdateProgress] = useState<{ percent: number; stage: string } | null>(null)
  const [updateStatusMsg, setUpdateStatusMsg] = useState<string | null>(null)
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const isAndroid = isAndroidMobileRuntime()

  const syncingRef = useRef(false)
  const lastSyncStartedRef = useRef(0)
  const didStartupSyncRef = useRef(false)
  const stateRef = useRef<AppState | null>(null)
  stateRef.current = state

  const sync = useCallback(async () => {
    if (syncingRef.current) return
    syncingRef.current = true
    lastSyncStartedRef.current = Date.now()
    setSyncing(true)
    try {
      const next = await window.hub.syncNow()
      setState(next)
    } finally {
      syncingRef.current = false
      setSyncing(false)
    }
  }, [])

  const checkForUpdates = useCallback(async (silent = true): Promise<UpdateInfo> => {
    const info = await window.hub.checkForUpdates(silent)
    setUpdateInfo(info)
    if (!silent) {
      setUpdateStatusMsg(info.hasUpdate ? `Update v${info.latestVersion} is ready to install!` : `You're on the latest version (v${info.currentVersion}).`)
    }
    return info
  }, [])

  const triggerAppUpdate = useCallback(async () => {
    const target = updateInfo ?? (await checkForUpdates(false))
    if (!target.hasUpdate) return
    setUpdatingApp(true)
    setUpdateStatusMsg(null)
    setUpdateProgress({ percent: 1, stage: 'Starting download…' })
    try {
      const res = await window.hub.installUpdate(target)
      setUpdateStatusMsg(res.message)
    } catch (err) {
      setUpdateStatusMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setUpdatingApp(false)
      setUpdateProgress(null)
    }
  }, [updateInfo, checkForUpdates])

  useEffect(() => {
    const offProgress = window.hub.onUpdateProgress((p) => setUpdateProgress(p))
    const initTimer = setTimeout(() => {
      void checkForUpdates(true).catch(() => undefined)
    }, 3500)
    const periodicTimer = setInterval(() => {
      void checkForUpdates(true).catch(() => undefined)
    }, 6 * 3600_000)
    return () => {
      offProgress()
      clearTimeout(initTimer)
      clearInterval(periodicTimer)
    }
  }, [checkForUpdates])

  useEffect(() => {
    window.hub.getState().then((initial) => {
      setState(initial)
      const shouldSyncOnOpen =
        !isAndroid || initial.settings.mobileAutoSyncOnOpen !== false || initial.settings.mobileBackgroundSync !== false
      if (!didStartupSyncRef.current && shouldSyncOnOpen && initial.sources.some((s) => s.connected)) {
        didStartupSyncRef.current = true
        void sync()
      }
    })
    const off = window.hub.onStateChanged(setState)
    const offNav = window.hubNav.onNavigate((r) => setRoute(r as Route))
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onMq = () => setSystemDark(mq.matches)
    mq.addEventListener('change', onMq)
    return () => {
      off()
      offNav()
      mq.removeEventListener('change', onMq)
    }
  }, [sync, isAndroid])

  // Always auto-sync when internet connection comes back online (both Laptop & Phone)
  useEffect(() => {
    const onOnline = () => {
      const cur = stateRef.current
      if (cur?.sources.some((s) => s.connected)) void sync()
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [sync])

  // Laptop always syncs automatically; Phone runs interval/resume auto-sync when enabled in Settings
  const autoBackgroundEnabled = !isAndroid || state?.settings.mobileBackgroundSync !== false

  useEffect(() => {
    if (!autoBackgroundEnabled) return

    const hasRecentBackgroundSync = (cur: AppState): boolean => {
      let latestMs = 0
      for (const s of cur.sources) {
        if (!s.connected || !s.lastSync) continue
        const ms = Date.parse(s.lastSync)
        if (Number.isFinite(ms) && ms > latestMs) latestMs = ms
      }
      if (!latestMs) return false
      const maxFreshAgeMs = Math.min(4 * 60_000, Math.max(2 * 60_000, ((cur.settings.syncIntervalMin ?? 15) * 60_000) / 2))
      return Date.now() - latestMs < maxFreshAgeMs
    }

    const syncIfDue = () => {
      const cur = stateRef.current
      if (!cur || !cur.sources.some((s) => s.connected)) return
      if (Date.now() - lastSyncStartedRef.current < RESUME_SYNC_COOLDOWN_MS) return
      if (hasRecentBackgroundSync(cur)) return
      void sync()
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void window.hub
          .getState()
          .then((fresh) => {
            setState(fresh)
            stateRef.current = fresh
            syncIfDue()
          })
          .catch(() => syncIfDue())
      }
    }
    const onFocus = () => syncIfDue()
    const onNativeResume = () => {
      void window.hub
        .getState()
        .then((fresh) => {
          setState(fresh)
          stateRef.current = fresh
          syncIfDue()
        })
        .catch(() => syncIfDue())
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    window.addEventListener('lumshub:resume', onNativeResume)

    const mins = Math.max(5, state?.settings.syncIntervalMin ?? 15)
    const timer = setInterval(() => {
      const cur = stateRef.current
      if (cur?.sources.some((s) => s.connected)) {
        void sync()
      }
    }, mins * 60_000)

    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('lumshub:resume', onNativeResume)
      clearInterval(timer)
    }
  }, [autoBackgroundEnabled, sync, state?.settings.syncIntervalMin])

  const activeTheme = resolveThemeSpec(state?.settings.theme, systemDark)
  const isDark = activeTheme.isDark
  const lastLightRef = useRef<Exclude<ThemeMode, 'system'>>('light')
  const lastDarkRef = useRef<Exclude<ThemeMode, 'system'>>('dark')

  if (state?.settings.theme && state.settings.theme !== 'system') {
    if (activeTheme.isDark) lastDarkRef.current = activeTheme.id
    else lastLightRef.current = activeTheme.id
  }

  useEffect(() => {
    document.documentElement.dataset.theme = activeTheme.id
    document.documentElement.classList.toggle('dark', activeTheme.isDark)
    syncAndroidSystemBars(activeTheme.bg, activeTheme.panel, activeTheme.isDark)
  }, [activeTheme.id, activeTheme.isDark, activeTheme.bg, activeTheme.panel])

  const toggleTheme = useCallback(() => {
    const next: ThemeMode = isDark ? lastLightRef.current : lastDarkRef.current
    window.hub.updateSettings({ theme: next }).then(setState)
  }, [isDark])

  const value = useMemo<HubContextValue | null>(() => {
    if (!state) return null
    const courseMap = new Map(state.courses.map((c) => [c.id, c]))
    return {
      state,
      route,
      navigate: (r) => setRoute(r),
      syncing,
      sync,
      setDone: (id, done) => {
        setState((s) => {
          if (!s) return s
          const d = { ...s.user.done }
          if (done) d[id] = new Date().toISOString()
          else delete d[id]
          return { ...s, user: { ...s.user, done: d } }
        })
        window.hub.setDone(id, done).then(setState)
      },
      markRead: (ids) => {
        const unread = ids.filter((id) => !state.user.read[id])
        if (unread.length) window.hub.markRead(unread).then(setState)
      },
      addTodo: (todo) => window.hub.addTodo(todo).then(setState),
      deleteTodo: (id) => window.hub.deleteTodo(id).then(setState),
      updateSettings: (patch) => window.hub.updateSettings(patch).then(setState),
      connect: async (id) => {
        setState(await window.hub.connect(id))
      },
      loginLmsWithCredentials: async (username, password) => {
        setState(await window.hub.loginLmsWithCredentials(username, password))
      },
      loginZambeelWithCredentials: async (username, password) => {
        setState(await window.hub.loginZambeelWithCredentials(username, password))
      },
      loginPiazzaWithCredentials: async (email, password) => {
        setState(await window.hub.loginPiazzaWithCredentials(email, password))
      },
      reviewProseItem: async (itemId, action, patch) => {
        setState(await window.hub.reviewProseItem(itemId, action, patch))
      },
      setGradeStats: async (gradeId, stats) => {
        setState(await window.hub.setGradeStats(gradeId, stats))
      },
      disconnect: async (id) => {
        setState(await window.hub.disconnect(id))
      },
      addClassSessions: async (sessions) => {
        setState(await window.hub.addClassSessions(sessions))
      },
      deleteClassSession: async (sessionId) => {
        setState(await window.hub.deleteClassSession(sessionId))
      },
      course: (id) => (id ? courseMap.get(id) : undefined),
      isDark,
      toggleTheme,
      appVersion: APP_VERSION,
      updateInfo,
      updatingApp,
      updateProgress,
      updateStatusMsg,
      checkForUpdates,
      triggerAppUpdate
    }
  }, [state, route, syncing, sync, isDark, toggleTheme, updateInfo, updatingApp, updateProgress, updateStatusMsg, checkForUpdates, triggerAppUpdate])

  if (!value) {
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <div className="h-6 w-6 rounded-full border-2 border-accent border-t-transparent spin" />
      </div>
    )
  }
  return <HubContext.Provider value={value}>{children}</HubContext.Provider>
}

export function useHub(): HubContextValue {
  const ctx = useContext(HubContext)
  if (!ctx) throw new Error('useHub must be used inside HubProvider')
  return ctx
}
