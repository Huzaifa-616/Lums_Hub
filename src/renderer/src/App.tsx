import { useEffect, useState, type ReactElement } from 'react'
import { FlaskConical, X } from 'lucide-react'
import { useHub } from '@/store'
import { Sidebar } from '@/components/Sidebar'
import { TodayPage } from '@/pages/Today'
import { DeadlinesPage } from '@/pages/Deadlines'
import { CalendarPage } from '@/pages/Calendar'
import { CoursesPage, CourseDetailPage } from '@/pages/Courses'
import { GradesPage } from '@/pages/Grades'
import { InboxPage } from '@/pages/Inbox'
import { SettingsPage } from '@/pages/Settings'

function SampleBanner() {
  const { state, navigate } = useHub()
  const [hidden, setHidden] = useState(false)
  if (!state.usingSampleData || hidden) return null
  return (
    <div className="mx-8 mt-2 mb-4 flex items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-600 dark:text-amber-300">
      <FlaskConical size={15} />
      <span className="flex-1">
        You're looking at <b>sample data</b>. Your real LMS, Outlook, Slack and Zambeel data will show up here once they're connected.
      </span>
      <button className="font-semibold underline-offset-2 hover:underline" onClick={() => navigate('/settings')}>
        Settings
      </button>
      <button onClick={() => setHidden(true)} className="rounded p-0.5 hover:bg-amber-500/20">
        <X size={14} />
      </button>
    </div>
  )
}

export default function App() {
  const { route } = useHub()

  // Scroll to top whenever the page changes
  useEffect(() => {
    document.getElementById('main-scroll')?.scrollTo({ top: 0 })
  }, [route])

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
    <div className="flex h-full overflow-hidden">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="drag h-10 shrink-0" />
        <main id="main-scroll" className="flex-1 overflow-y-auto">
          <SampleBanner />
          <div key={route} className="mx-auto max-w-[1200px] px-8 pb-12 animate-in">
            {page}
          </div>
        </main>
      </div>
    </div>
  )
}
