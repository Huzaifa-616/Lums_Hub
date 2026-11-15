import type {
  Announcement,
  CalendarEvent,
  ClassSession,
  Course,
  DeadlineItem,
  Email,
  Grade,
  PiazzaPost,
  SlackMessage,
  SourceData
} from '../../shared/types'

/**
 * Realistic sample data for a LUMS freshman, so the app can be explored
 * before any real account is connected. Dates are generated relative to "now".
 */
export function generateSampleData(now = new Date()): SourceData {
  const H = 3600_000
  const D = 24 * H

  // Helper: a date `days` from today at a given hour/minute (local time)
  const at = (days: number, hour: number, minute = 0): string => {
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() + days)
    d.setHours(hour, minute, 0, 0)
    return d.toISOString()
  }
  const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString()

  const courses: Course[] = [
    { id: 's-cs100', code: 'CS 100', name: 'Computational Problem Solving', instructor: 'Dr. Ayesha Malik', color: '#4f7290', source: 'sample' },
    { id: 's-math101', code: 'MATH 101', name: 'Calculus I', instructor: 'Dr. Imran Qureshi', color: '#b8862b', source: 'sample' },
    { id: 's-econ100', code: 'ECON 100', name: 'Principles of Economics', instructor: 'Dr. Sana Farooq', color: '#5a8a5e', source: 'sample' },
    { id: 's-wr100', code: 'WR 100', name: 'Writing & Communication', instructor: 'Ms. Hira Siddiqui', color: '#b5654a', source: 'sample' },
    { id: 's-ss102', code: 'SS 102', name: 'Pakistan Studies', instructor: 'Dr. Usman Raza', color: '#8a5a7a', source: 'sample' }
  ]

  const items: DeadlineItem[] = [
    { id: 's-i1', courseId: 's-cs100', title: 'PA2: Recursion & Lists', type: 'assignment', due: at(0, 23, 55), source: 'sample', description: 'Submit a .zip with your Python files on LMS.' },
    { id: 's-i2', courseId: 's-math101', title: 'Quiz 4: Limits & Continuity', type: 'quiz', due: at(1, 11, 0), source: 'sample', description: 'In class, 20 minutes. Sections 2.4–2.6.' },
    { id: 's-i3', courseId: 's-wr100', title: 'Argumentative Essay – Draft 1', type: 'assignment', due: at(2, 17, 0), source: 'sample', description: '1200 words, upload to Turnitin via LMS.' },
    { id: 's-i4', courseId: 's-econ100', title: 'Problem Set 3', type: 'assignment', due: at(3, 23, 59), source: 'sample' },
    { id: 's-i5', courseId: 's-cs100', title: 'Lab 7: Dictionaries', type: 'lab', due: at(4, 18, 0), source: 'sample' },
    { id: 's-i6', courseId: 's-ss102', title: 'Reading Response 5', type: 'assignment', due: at(5, 23, 0), source: 'sample' },
    { id: 's-i7', courseId: 's-math101', title: 'Midterm Exam', type: 'exam', due: at(8, 9, 0), source: 'sample', description: 'SDSB B1. Bring your LUMS ID card. Calculators not allowed.' },
    { id: 's-i8', courseId: 's-econ100', title: 'Group Project Proposal', type: 'project', due: at(10, 17, 0), source: 'sample' },
    { id: 's-i9', courseId: 's-cs100', title: 'Quiz 5', type: 'quiz', due: at(12, 14, 0), source: 'sample' },
    { id: 's-i10', courseId: 's-wr100', title: 'Peer Review Feedback', type: 'assignment', due: at(-1, 23, 0), source: 'sample', submitted: true },
    { id: 's-i11', courseId: 's-econ100', title: 'Problem Set 2', type: 'assignment', due: at(-4, 23, 59), source: 'sample', submitted: true },
    { id: 's-i12', courseId: 's-ss102', title: 'Reading Response 4', type: 'assignment', due: at(-2, 23, 0), source: 'sample' }
  ]

  const grades: Grade[] = [
    { id: 's-g1', courseId: 's-cs100', title: 'PA1: Basics of Python', score: 92, max: 100, weight: 8, classAverage: 78, releasedAt: ago(5 * H), source: 'sample' },
    { id: 's-g2', courseId: 's-math101', title: 'Quiz 3', score: 7.5, max: 10, weight: 3, classAverage: 6.2, releasedAt: ago(1 * D), source: 'sample' },
    { id: 's-g3', courseId: 's-econ100', title: 'Problem Set 2', score: 18, max: 20, weight: 5, classAverage: 15.4, releasedAt: ago(2 * D), source: 'sample' },
    { id: 's-g4', courseId: 's-wr100', title: 'Reflection Paper', score: 8, max: 10, weight: 10, classAverage: 7.6, releasedAt: ago(4 * D), source: 'sample' },
    { id: 's-g5', courseId: 's-cs100', title: 'Quiz 4', score: 14, max: 20, weight: 3, classAverage: 12.8, releasedAt: ago(6 * D), source: 'sample' },
    { id: 's-g6', courseId: 's-math101', title: 'Quiz 2', score: 9, max: 10, weight: 3, classAverage: 7.1, releasedAt: ago(9 * D), source: 'sample' },
    { id: 's-g7', courseId: 's-ss102', title: 'Reading Response 1–3', score: 26, max: 30, weight: 15, classAverage: 23, releasedAt: ago(10 * D), source: 'sample' },
    { id: 's-g8', courseId: 's-econ100', title: 'Problem Set 1', score: 16, max: 20, weight: 5, classAverage: 14.9, releasedAt: ago(14 * D), source: 'sample' },
    { id: 's-g9', courseId: 's-cs100', title: 'Quiz 3', score: 18, max: 20, weight: 3, classAverage: 13.5, releasedAt: ago(13 * D), source: 'sample' },
    { id: 's-g10', courseId: 's-math101', title: 'Quiz 1', score: 6, max: 10, weight: 3, classAverage: 6.8, releasedAt: ago(16 * D), source: 'sample' }
  ]

  // LUMS-style slots: Mon/Wed and Tue/Thu pairs
  const sessions: ClassSession[] = [
    { id: 's-c1', courseId: 's-cs100', day: 1, start: '09:30', end: '10:45', location: 'SBASSE 9-A', kind: 'lecture' },
    { id: 's-c2', courseId: 's-cs100', day: 3, start: '09:30', end: '10:45', location: 'SBASSE 9-A', kind: 'lecture' },
    { id: 's-c3', courseId: 's-cs100', day: 5, start: '14:00', end: '15:50', location: 'CS Lab 1', kind: 'lab' },
    { id: 's-c4', courseId: 's-math101', day: 1, start: '11:00', end: '12:15', location: 'SDSB A2', kind: 'lecture' },
    { id: 's-c5', courseId: 's-math101', day: 3, start: '11:00', end: '12:15', location: 'SDSB A2', kind: 'lecture' },
    { id: 's-c6', courseId: 's-math101', day: 4, start: '17:00', end: '17:50', location: 'Academic Block 10', kind: 'recitation' },
    { id: 's-c7', courseId: 's-econ100', day: 2, start: '08:00', end: '09:15', location: 'SDSB B1', kind: 'lecture' },
    { id: 's-c8', courseId: 's-econ100', day: 4, start: '08:00', end: '09:15', location: 'SDSB B1', kind: 'lecture' },
    { id: 's-c9', courseId: 's-wr100', day: 2, start: '12:30', end: '13:45', location: 'SAHSOL 1', kind: 'lecture' },
    { id: 's-c10', courseId: 's-wr100', day: 4, start: '12:30', end: '13:45', location: 'SAHSOL 1', kind: 'lecture' },
    { id: 's-c11', courseId: 's-ss102', day: 1, start: '15:30', end: '16:45', location: 'MGSHSS 2', kind: 'lecture' },
    { id: 's-c12', courseId: 's-ss102', day: 3, start: '15:30', end: '16:45', location: 'MGSHSS 2', kind: 'lecture' }
  ]

  const announcements: Announcement[] = [
    { id: 's-a1', courseId: 's-math101', title: 'Midterm syllabus & room', body: 'The midterm will cover chapters 1–3 (up to 3.5). It will be held in SDSB B1. Past papers have been uploaded under Resources.', author: 'Dr. Imran Qureshi', postedAt: ago(3 * H), source: 'sample' },
    { id: 's-a2', courseId: 's-cs100', title: 'PA2 deadline reminder + office hours', body: 'Extra TA office hours today 5–7pm in the CS lounge. No extensions will be granted for PA2.', author: 'Dr. Ayesha Malik', postedAt: ago(7 * H), source: 'sample' },
    { id: 's-a3', courseId: 's-econ100', title: 'Group formation for the project', body: 'Form groups of 4 and fill the sign-up sheet by Friday. Unassigned students will be placed randomly.', author: 'Dr. Sana Farooq', postedAt: ago(1 * D + 2 * H), source: 'sample' },
    { id: 's-a4', courseId: 's-wr100', title: 'Writing Center appointments', body: 'Book a session at the Writing Center before submitting Draft 1. Bring your outline.', author: 'Ms. Hira Siddiqui', postedAt: ago(2 * D), source: 'sample' },
    { id: 's-a5', courseId: 's-ss102', title: 'Class rescheduled', body: "Wednesday's class is moved to Thursday 5pm in the same room due to a university event.", author: 'Dr. Usman Raza', postedAt: ago(3 * D), source: 'sample' }
  ]

  const emails: Email[] = [
    { id: 's-e1', from: 'registrar@lums.edu.pk', fromName: 'Office of the Registrar', subject: 'Fall 2026 midterm examination schedule', preview: 'Dear students, the midterm examination schedule has been published on Zambeel. Please check for clashes…', receivedAt: ago(2 * H), important: true, source: 'sample' },
    { id: 's-e2', from: 'ayesha.malik@lums.edu.pk', fromName: 'Dr. Ayesha Malik', subject: '[CS 100] Clarification on PA2 Part C', preview: 'For part C you may assume the list is non-empty. Do not use built-in sort functions…', receivedAt: ago(5 * H), important: true, courseId: 's-cs100', source: 'sample' },
    { id: 's-e3', from: 'oas@lums.edu.pk', fromName: 'Office of Academic Support', subject: 'Peer tutoring sessions for freshmen', preview: 'Struggling with Calculus or CS? Free peer tutoring sessions are now open for booking…', receivedAt: ago(9 * H), important: false, source: 'sample' },
    { id: 's-e4', from: 'sana.farooq@lums.edu.pk', fromName: 'Dr. Sana Farooq', subject: '[ECON 100] Problem Set 3 released', preview: 'Problem Set 3 is now available on LMS and is due next week. Question 4 is optional…', receivedAt: ago(1 * D), important: true, courseId: 's-econ100', source: 'sample' },
    { id: 's-e5', from: 'sports@lums.edu.pk', fromName: 'LUMS Sports Office', subject: 'Inter-school futsal trials this weekend', preview: 'Trials will be held at the sports complex on Saturday at 4pm…', receivedAt: ago(1 * D + 5 * H), important: false, source: 'sample' },
    { id: 's-e6', from: 'finance@lums.edu.pk', fromName: 'Student Finance', subject: 'Fee voucher reminder', preview: 'This is a reminder that the second installment is due by the end of the month…', receivedAt: ago(2 * D), important: true, source: 'sample' },
    { id: 's-e7', from: 'hira.siddiqui@lums.edu.pk', fromName: 'Ms. Hira Siddiqui', subject: '[WR 100] Essay rubric attached', preview: 'Please find attached the rubric for the argumentative essay. Pay attention to the thesis…', receivedAt: ago(3 * D), important: true, courseId: 's-wr100', source: 'sample' }
  ]

  const slack: SlackMessage[] = [
    { id: 's-s1', workspace: 'CS 100 Fall 26', channel: '#pa2-help', author: 'TA Bilal', text: '@you your question about the base case is answered in the pinned thread 📌', postedAt: ago(40 * 60_000), mention: true, courseId: 's-cs100', source: 'sample' },
    { id: 's-s2', workspace: 'CS 100 Fall 26', channel: '#announcements', author: 'Dr. Ayesha Malik', text: 'Lab 7 handout is up. Please read it before Friday’s lab.', postedAt: ago(3 * H), mention: false, courseId: 's-cs100', source: 'sample' },
    { id: 's-s3', workspace: 'MATH 101', channel: '#general', author: 'TA Zainab', text: 'Recitation slides for this week have been uploaded. Midterm review session on Sunday!', postedAt: ago(6 * H), mention: false, courseId: 's-math101', source: 'sample' },
    { id: 's-s4', workspace: 'ECON 100', channel: 'Direct message', author: 'Hamza (group)', text: 'Are you free after class tomorrow to discuss the proposal?', postedAt: ago(8 * H), mention: true, courseId: 's-econ100', source: 'sample' },
    { id: 's-s5', workspace: 'CS 100 Fall 26', channel: '#random', author: 'Ali', text: 'anyone going to the coding society meetup?', postedAt: ago(1 * D), mention: false, courseId: 's-cs100', source: 'sample' }
  ]

  const piazza: PiazzaPost[] = [
    { id: 's-p1', courseId: 's-cs100', className: 'CS 100', subject: '[PA2] Common mistakes & starter code update', snippet: 'We pushed a minor fix to the starter file test_pa2.py. Please re-download if you downloaded before Tuesday 6pm.', postedAt: ago(2 * H), kind: 'note', instructor: true, pinned: true, source: 'sample' },
    { id: 's-p2', courseId: 's-cs100', className: 'CS 100', subject: 'Maximum recursion depth exceeded on test case 4', snippet: 'Instructor answer: Make sure your base case handles empty lists (len(lst) == 0) before indexing lst[0].', postedAt: ago(6 * H), kind: 'question', instructor: true, pinned: false, source: 'sample' },
    { id: 's-p3', courseId: 's-math101', className: 'MATH 101', subject: 'Practice problems for Quiz 4 (Limits & Continuity)', snippet: 'Worked solutions to the practice sheet from recitation have been attached below.', postedAt: ago(1 * D), kind: 'note', instructor: true, pinned: true, source: 'sample' }
  ]

  const events: CalendarEvent[] = [
    { id: 's-ev1', title: 'Advisor meeting', start: at(1, 15, 0), end: at(1, 15, 30), location: 'SBASSE Faculty Office 9-112', source: 'sample' },
    { id: 's-ev2', title: 'Midterm review session (MATH 101)', start: at(6, 16, 0), end: at(6, 18, 0), location: 'SDSB A2', courseId: 's-math101', source: 'sample' },
    { id: 's-ev3', title: 'Coding society meetup', start: at(2, 18, 30), end: at(2, 20, 0), location: 'PDC', source: 'sample' }
  ]

  return { courses, items, grades, sessions, announcements, emails, slack, piazza, events }
}
