import { useEffect, useState, type ReactElement } from 'react'
import { useHub } from '@/store'
import { DesktopRail, PhoneNav } from '@/components/Sidebar'
import { QuickSearchDialog } from '@/components/QuickSearchDialog'
import { isAndroidMobileRuntime } from '@/mobile/androidHub'
import { TodayPage } from '@/pages/Today'
import { DeadlinesPage } from '@/pages/Deadlines'
import { CalendarPage } from '@/pages/Calendar'
import { CoursesPage, CourseDetailPage } from '@/pages/Courses'
import { GradesPage } from '@/pages/Grades'
import { InboxPage } from '@/pages/Inbox'
import { SettingsPage } from '@/pages/Settings'

export default function App() {
  const { route } = useHub()
  const [searchOpen, setSearchOpen] = useState(false)
  const isMobile = isAndroidMobileRuntime()

  useEffect(() => {
    document.getElementById('main-scroll')?.scrollTo({ top: 0 })
  }, [route])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  let page: ReactElement
  if (route === '/today') page = <TodayPage />
  else if (route === '/deadlines') page = <DeadlinesPage />
  else if (route === '/calendar') page = <CalendarPage />
  else if (route === '/courses') page = <CoursesPage />
  else if (route.startsWith('/courses/')) page = <CourseDetailPage id={route.slice('/courses/'.length)} />
  else if (route === '/grades') page = <GradesPage />
  else if (route === '/inbox') page = <InboxPage />
  else page = <SettingsPage />

  return (
    <div className="flex h-full overflow-hidden bg-bg">
      <DesktopRail onOpenSearch={() => setSearchOpen(true)} />
      <div className="flex min-w-0 flex-1 flex-col pr-[env(safe-area-inset-right)]">
        {/* Seamless desktop window drag strip on Windows/Mac; compact status-bar safe area on iPad/tablets */}
        {isMobile ? (
          <div className="hidden h-[max(0.5rem,env(safe-area-inset-top))] shrink-0 md:block" />
        ) : (
          <div className="drag hidden h-10 shrink-0 md:block" />
        )}
        <PhoneNav onOpenSearch={() => setSearchOpen(true)} />
        <main id="main-scroll" className="min-h-0 flex-1 overflow-y-auto">
          <div
            key={route}
            className="mx-auto max-w-[960px] pt-4 pr-[max(1rem,env(safe-area-inset-right))] pb-24 pl-[max(1rem,env(safe-area-inset-left))] animate-in sm:px-6 md:px-10 md:pt-1 md:pb-[max(3.5rem,calc(1.5rem+env(safe-area-inset-bottom)))]"
          >
            {page}
          </div>
        </main>
      </div>
      {searchOpen && <QuickSearchDialog onClose={() => setSearchOpen(false)} />}
    </div>
  )
}
