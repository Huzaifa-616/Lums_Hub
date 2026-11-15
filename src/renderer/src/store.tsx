import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppState, Course, NewTodo, Settings, SourceId } from '@shared/types'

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
  clearSampleData(): void
  loadSampleData(): void
  connect(id: SourceId): Promise<void>
  loginLmsWithCredentials(username: string, password: string): Promise<void>
  disconnect(id: SourceId): Promise<void>
  setLmsCalendarLink(url: string): Promise<void>
  course(id?: string): Course | undefined
  isDark: boolean
}

const HubContext = createContext<HubContextValue | null>(null)

export function HubProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null)
  const [route, setRoute] = useState<Route>('/today')
  const [syncing, setSyncing] = useState(false)
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)

  useEffect(() => {
    window.hub.getState().then(setState)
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
  }, [])

  const isDark = state ? state.settings.theme === 'dark' || (state.settings.theme === 'system' && systemDark) : true

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark)
  }, [isDark])

  const sync = useCallback(async () => {
    setSyncing(true)
    try {
      setState(await window.hub.syncNow())
    } finally {
      setTimeout(() => setSyncing(false), 400)
    }
  }, [])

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
        // Optimistic update so the checkbox feels instant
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
      clearSampleData: () => window.hub.clearSampleData().then(setState),
      loadSampleData: () => window.hub.loadSampleData().then(setState),
      connect: async (id) => {
        setState(await window.hub.connect(id))
      },
      loginLmsWithCredentials: async (username, password) => {
        setState(await window.hub.loginLmsWithCredentials(username, password))
      },
      disconnect: async (id) => {
        setState(await window.hub.disconnect(id))
      },
      setLmsCalendarLink: async (url) => {
        setState(await window.hub.setLmsCalendarLink(url))
      },
      course: (id) => (id ? courseMap.get(id) : undefined),
      isDark
    }
  }, [state, route, syncing, sync, isDark])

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
