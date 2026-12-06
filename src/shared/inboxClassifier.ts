import type { Course, DeadlineItem, Email, EmailTier } from './types'

export const LUMS_SOCIETIES = [
  'SPADES',
  'LES',
  'LCSS',
  'LDS',
  'LMA',
  'LAS',
  'LAC',
  'DRUMS',
  'SLUMS',
  'FEMaLe',
  'AIESEC',
  'LRS',
  'INDEX',
  'IEEE',
  'ACM',
  'LAW',
  'LUMS Daily Student'
] as const

const SOCIETY_REGEXES: [RegExp, string][] = [
  [/\bspades\b|\bpsifi\b/i, 'SPADES'],
  [/\bles\b|\blums\s+entrepreneur/i, 'LES'],
  [/\blcss\b|\bcommunity\s+service|\bblood\s+drive|\bdonation\s+drive/i, 'LCSS'],
  [/\blds\b|\bdaily\s+student/i, 'LDS'],
  [/\blma\b|\bmedia\s+arts/i, 'LMA'],
  [/\blas\b|\badventure\s+society/i, 'LAS'],
  [/\blac\b|\barts?\s+club/i, 'LAC'],
  [/\bdrums\b|\bdramatics/i, 'DRUMS'],
  [/\bslums\b|\bsports\s+at\s+lums|\bolympiad/i, 'SLUMS'],
  [/\bfemale\b\s+society|\bfeminist/i, 'FEMaLe'],
  [/\baiesec\b/i, 'AIESEC'],
  [/\blrs\b|\breligious\s+society/i, 'LRS'],
  [/\bindex\b\s+design/i, 'INDEX'],
  [/\bieee\b/i, 'IEEE'],
  [/\bacm\b/i, 'ACM']
]

const LOW_PRIORITY_MASS_RE =
  /\b(lost\s*(?:&|and)\s*found|missing\s+(?:airpods|wallet|card|bottle|charger|keys|glasses|umbrella)|carpool|ride\s+to|anyone\s+going\s+to|bake\s+sale|food\s+stall|concert|jam\s+session|movie\s+screening|open\s+mic|carnival|recruitment\s+drive|merch\s+drop|promo|newsletter|digest|unsubscribe)\b/i

const IMPORTANT_CAMPUS_RE =
  /\b(registrar|ro\s+helpdesk|zambeel|enrollment|add\s*\/\s*drop|exam\s+schedule|tuition|fee\s+bill|voucher|financial\s+aid|scholarship|dean|disciplinary|hostel|housing|advising|probation|graduation|transcript|osa|ist\s+helpdesk)\b/i

const ACADEMIC_SIGNAL_RE =
  /\b(lms|sakai|piazza|gradescope|turnitin|assignment|pset|problem\s+set|quiz|mid\s*-?term|final\s+exam|gradebook|marks|graded|submission|extension|deadline|recitation|tutorial|lab\b|office\s+hours?|lecture|class|classes|session|cancelled|canceled|rescheduled|postponed|makeup|make-up|relocated|venue|room\s+change|online\s+class|zoom|teams\s+link|attendance|ta\b|instructor|professor|faculty|dear\s+students)\b/i

/**
 * Classifies a LUMS Outlook email into:
 * - `academic`: Course/TA/LMS/Gradescope/exam emails (highest priority)
 * - `society`: Matches a LUMS society in the user's `pinnedSocieties` list (or all societies if user tabs into Societies)
 * - `campus`: Official LUMS Registrar / Fee / Advising / Housing notices
 * - `muted`: Unpinned society blasts, lost & found, carpools, bake sales, mass promos (quietly collapsed, zero badge noise)
 */
export function classifyLumsEmail(
  email: Email,
  courses: Course[],
  pinnedSocieties: string[] = []
): { tier: EmailTier; societyTag?: string; important: boolean } {
  const hay = `${email.fromName} ${email.from} ${email.subject} ${email.preview}`

  // 1) Explicit course match or instructor name match -> always `academic`
  if (email.courseId) {
    return { tier: 'academic', important: true }
  }
  for (const c of courses) {
    if (c.instructor && c.instructor.length >= 5 && hay.toLowerCase().includes(c.instructor.toLowerCase())) {
      return { tier: 'academic', important: true }
    }
  }

  // 2) Check society match first so society blasts mentioning "quiz competition" or "deadline to apply" don't masquerade as courses
  let detectedSociety: string | undefined
  for (const [re, tag] of SOCIETY_REGEXES) {
    if (re.test(hay)) {
      detectedSociety = tag
      break
    }
  }
  if (!detectedSociety && /\b(society|club|chapter|council|executive\s+body|directorate)\b/i.test(hay) && !IMPORTANT_CAMPUS_RE.test(hay)) {
    detectedSociety = 'Society'
  }

  if (detectedSociety) {
    const pinnedSet = new Set(pinnedSocieties.map((s) => s.trim().toUpperCase()))
    const isPinned = pinnedSet.has(detectedSociety.toUpperCase())
    return {
      tier: isPinned ? 'society' : 'muted',
      societyTag: detectedSociety,
      important: isPinned
    }
  }

  // 3) Low-priority student mass blasts (Lost & Found, Carpool, etc.)
  if (LOW_PRIORITY_MASS_RE.test(hay)) {
    return { tier: 'muted', important: false }
  }

  // 4) Academic signals (Sakai, Gradescope, TA, quiz/assignment/pset)
  if (ACADEMIC_SIGNAL_RE.test(hay)) {
    return { tier: 'academic', important: true }
  }

  // 5) Important university administrative notices (Registrar, Fees, Financial Aid, Advising)
  if (IMPORTANT_CAMPUS_RE.test(hay)) {
    return { tier: 'campus', important: true }
  }

  // Default: keep direct/general campus emails visible (never mute unless matched by society/mass-spam filters above!)
  return {
    tier: 'campus',
    important: true
  }
}

const REFERENCE_ITEM_RE =
  /\b(office\s+hours?|oh\s+schedule|tutorial\s+(?:room|venue|session|slot)|recitation\s+(?:room|venue|notes)|help\s+session|review\s+session|ta\s+hours|reading\s+(?:list|material)|optional\s+reading|syllabus|lecture\s+(?:slides|notes)|guest\s+lecture|seminar\s+talk|room\s+change|venue\s+change)\b/i

const GRADED_OVERRIDE_RE =
  /\b(submit|submission|due|gradescope|turnitin|graded|marks|points|worth\s+\d+%|pset|problem\s+set|homework|\bhw\s*\d|assignment\s*\d|quiz\s*\d|mid\s*-?term|final\s+exam)\b/i

/**
 * Determines whether a calendar/prose item is informational Reference material
 * (e.g. office hours, review sessions, venue notices) rather than a graded deliverable.
 */
export function detectReferenceItem(item: Pick<DeadlineItem, 'title' | 'type' | 'source' | 'description'>): boolean {
  if (item.source === 'manual') return false
  if (item.type === 'exam' || item.type === 'quiz') return false
  const text = `${item.title} ${item.description ?? ''}`
  if (REFERENCE_ITEM_RE.test(text) && !GRADED_OVERRIDE_RE.test(item.title)) {
    return true
  }
  return false
}
