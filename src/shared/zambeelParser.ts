import type { CalendarEvent, ClassSession, Course, DeadlineItem, Grade, ZambeelSummary } from './types'

const COURSE_COLORS = ['#4f7290', '#b8862b', '#5a8a5e', '#b5654a', '#8a5a7a', '#5f8a8b', '#9a6b3f', '#6b6f9a', '#7a8a4f']

export const LUMS_GRADE_POINTS: Record<string, number> = {
  'A+': 4.0,
  A: 4.0,
  'A-': 3.7,
  'B+': 3.3,
  B: 3.0,
  'B-': 2.7,
  'C+': 2.3,
  C: 2.0,
  'C-': 1.7,
  'D+': 1.3,
  D: 1.0,
  F: 0.0
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11
}

const DAY_TOKENS: [RegExp, number][] = [
  [/\b(mon(?:day)?|mo)\b/i, 1],
  [/\b(tue(?:sday)?|tu)\b/i, 2],
  [/\b(wed(?:nesday)?|we)\b/i, 3],
  [/\b(thu(?:rsday)?|th)\b/i, 4],
  [/\b(fri(?:day)?|fr)\b/i, 5],
  [/\b(sat(?:urday)?|sa)\b/i, 6],
  [/\b(sun(?:day)?|su)\b/i, 0]
]

function shortHash(s: string): string {
  let h = 5381
  for (const ch of s) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0
  return h.toString(36)
}

function colorFor(key: string): string {
  let h = 0
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COURSE_COLORS[h % COURSE_COLORS.length]
}

/**
 * Injected into PeopleSoft frames (Desktop Electron & Android WebView) to extract BOTH:
 * 1) Structured leaf HTML `<table>` headers (`__PS_HDR__`) and rows (`__PS_ROW__`) so multi-cell
 *    PeopleSoft grids (`SSR_SSENRL_EXAM_L`, `LAM_STDNT_GRADES`, `SSR_SSENRL_GRADE`, `SSR_SSENRL_LIST`)
 *    keep all columns intact on one tab-separated row instead of splitting across `\n` divs.
 * 2) Specific PeopleSoft span IDs (GPA stats, course header titles, exam fields) + plain `innerText`.
 */
export const ZAMBEEL_DOM_EXTRACTOR_JS = `
(() => {
  if (!document || !document.body) return '';
  const out = [];
  const clean = (s) => String(s || '').replace(/\\u00A0/g, ' ').replace(/\\s+/g, ' ').trim();

  // Capture page title / selected class / active term header banners in PeopleSoft
  const banners = document.querySelectorAll(
    "[id*='DERIVED_REGFRM1_SSR_STDNTKEY_DESCR'], [id*='STDNTKEY_DESCR'], [id*='TERM_DESCR'], [id*='DERIVED_SSR_FL'], [id*='DERIVED_CLS_DTL'], [id*='DERIVED_LAM'], [id*='SSR_STDNTGRADES'], [id*='CLASS_TBL_VW'], .PAPAGETITLE, .PSSRCHSUBTITLE, h1, h2"
  );
  banners.forEach((el) => {
    const t = clean(el.innerText || el.textContent);
    if (t && t.length >= 4 && t.length <= 160) out.push('__PS_BANNER__\\t' + t);
  });

  // Capture explicit PeopleSoft GPA stat fields if present by ID (no '$' in CSS selector!)
  const termGpaEl = document.querySelector("[id*='GPA_TERM'], [id*='STATS_ENRL'], [id*='TERM_GPA']");
  if (termGpaEl && /^[0-4]\\.\\d{1,3}$/.test(clean(termGpaEl.textContent))) {
    out.push('Term GPA: ' + clean(termGpaEl.textContent));
  }
  const cumGpaEl = document.querySelector("[id*='GPA_CUM'], [id*='STATS_CUMS'], [id*='CUM_GPA']");
  if (cumGpaEl && /^[0-4]\\.\\d{1,3}$/.test(clean(cumGpaEl.textContent))) {
    out.push('Cumulative GPA: ' + clean(cumGpaEl.textContent));
  }

  // Extract every data table row without inner-div newline fragmentation
  const tables = document.querySelectorAll('table');
  tables.forEach((tbl) => {
    const rows = Array.from(tbl.rows || []);
    let emittedHeader = false;
    for (const tr of rows) {
      // Skip outer layout wrapper rows that contain nested tables
      if (tr.querySelector('table')) continue;
      const ths = Array.from(tr.querySelectorAll(':scope > th'));
      if (ths.length >= 2) {
        const hCells = ths.map((c) => clean(c.innerText || c.textContent));
        if (hCells.some(Boolean)) {
          out.push('__PS_HDR__\\t' + hCells.join('\\t'));
          emittedHeader = true;
        }
        continue;
      }
      const tds = Array.from(tr.querySelectorAll(':scope > td'));
      if (tds.length >= 1) {
        const cells = tds.map((c) => clean(c.innerText || c.textContent));
        const nonEmptyCells = cells.filter(Boolean);
        if (nonEmptyCells.length === 1 && /\\b[A-Za-z]{2,5}\\s*[-–]?\\s*\\d{3,4}[A-Za-z]?\\b/.test(nonEmptyCells[0])) {
          out.push('__PS_BANNER__\\t' + nonEmptyCells[0]);
        } else if (tds.length >= 2 && nonEmptyCells.length >= 2) {
          // Heuristic: if first row of a border/grid table looks like column headers using <td>
          if (!emittedHeader && cells.some((x) => /^(class|course|begin\\s*date|due\\s*date|assignment|exam\\s*date|units|grading|grade|out\\s*of|schedule|statistics)$/i.test(x))) {
            out.push('__PS_HDR__\\t' + cells.join('\\t'));
            emittedHeader = true;
          } else {
            out.push('__PS_ROW__\\t' + cells.join('\\t'));
          }
        }
      }
    }
  });

  const bodyTxt = (document.body.innerText || '').trim();
  if (bodyTxt) out.push(bodyTxt);
  return out.join('\\n');
})()
`

export function isBogusCourseId(idOrCode: string): boolean {
  const upper = idOrCode.replace(/^course:/i, '').replace(/\s+/g, '').toUpperCase()
  return /^(SDSB|SBASSE|MCB|REDC|SAHSOL|SOE|PDC|AUDI|ROOM|HALL|BLDG|BLOCK)\d/.test(upper)
}

export function parseZambeelCourseCode(text: string): { code: string; key: string; section?: string; afterCode: string } | null {
  const m = text.match(/\b([A-Za-z]{2,5})\s*[-–_]?\s*(\d{3,4}[A-Za-z]?)(?:\s*[-–]\s*([SLRT]\d{1,2}|0?\d{1,2}))?\b/)
  if (!m) return null
  const prefix = m[1].toUpperCase()
  const num = m[2].toUpperCase()
  // Block PeopleSoft keywords AND LUMS building/hall codes (e.g. SDSB-101, SBASSE 10-301, MCB A-13, REDC, SAHSOL, SOE, PDC)
  if (
    /^(FALL|SPRG|SUMM|WINT|YEAR|TERM|SECT|ROOM|WEEK|PART|PAGE|HTTP|UNIT|GRAD|EXAM|TIME|DATE|HALL|BLDG|BLOCK|QUIZ|TEST|ASSG|LABS|PROJ|FROM|STAT|CUMU|COMB|PASS|SDSB|SBASSE|MCB|REDC|SAHSOL|SOE|PDC|AUDI)$/.test(
      prefix
    )
  ) {
    return null
  }
  const section = m[3] ? m[3].toUpperCase() : undefined
  const after = text.slice((m.index ?? 0) + m[0].length).replace(/^[\s\-–:|·,()]+/, '').trim()
  return { code: `${prefix} ${num}`, key: `${prefix}${num}`, section, afterCode: after }
}

function parseDays(dayStr: string): number[] {
  const days = new Set<number>()
  const compactMatches = dayStr.match(/(?:Mo|Tu|We|Th|Fr|Sa|Su)+/g)
  if (compactMatches) {
    const map: Record<string, number> = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 }
    for (const token of compactMatches) {
      for (const p of token.match(/Mo|Tu|We|Th|Fr|Sa|Su/g) ?? []) {
        if (map[p] !== undefined) days.add(map[p])
      }
    }
  }
  for (const [re, d] of DAY_TOKENS) {
    if (re.test(dayStr)) days.add(d)
  }
  return [...days].sort((a, b) => a - b)
}

function to24h(timeStr: string): string | null {
  const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2])
  const ampm = m[3]?.toUpperCase()
  if (ampm === 'PM' && h < 12) h += 12
  if (ampm === 'AM' && h === 12) h = 0
  if (h < 0 || h > 23 || min < 0 || min > 59) return null
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

function detectDateOrder(rawText: string): 'MDY' | 'DMY' {
  let mdyHits = 0
  let dmyHits = 0
  for (const m of rawText.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/g)) {
    const a = Number(m[1])
    const b = Number(m[2])
    if (a <= 12 && b > 12 && b <= 31) mdyHits++
    else if (a > 12 && a <= 31 && b <= 12) dmyHits++
  }
  if (dmyHits > mdyHits) return 'DMY'
  return 'MDY'
}

function parseFlexibleDate(text: string, preferOrder: 'MDY' | 'DMY' = 'DMY'): { year: number; month: number; day: number } | null {
  // 1) YYYY-MM-DD
  const iso = text.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2]) - 1
    const day = Number(iso[3])
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) return { year, month, day }
  }

  // 2) DD-MMM-YYYY or DD Month YYYY (e.g. 18-Dec-2026, 18 Dec 2026, Friday 18 December 2026)
  const dMonY = text.match(
    /\b(\d{1,2})[\s\-/]+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s,\-/]*(20\d{2}|\d{2})?\b/i
  )
  if (dMonY) {
    const day = Number(dMonY[1])
    const month = MONTHS[dMonY[2].toLowerCase()]
    let year = dMonY[3] ? Number(dMonY[3]) : new Date().getFullYear()
    if (year < 100) year += 2000
    if (month !== undefined && day >= 1 && day <= 31) return { year, month, day }
  }

  // 3) Month DD, YYYY (e.g. Dec 18, 2026 or December 18 2026)
  const monDY = text.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:[\s,]+(20\d{2}))?\b/i
  )
  if (monDY) {
    const month = MONTHS[monDY[1].toLowerCase()]
    const day = Number(monDY[2])
    const year = monDY[3] ? Number(monDY[3]) : new Date().getFullYear()
    if (month !== undefined && day >= 1 && day <= 31) return { year, month, day }
  }

  // 4) Numeric DD/MM/YYYY or MM/DD/YYYY (also supports 2-digit year like 18/12/26)
  const num = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2}|\d{2})\b/)
  if (num) {
    const a = Number(num[1])
    const b = Number(num[2])
    let year = Number(num[3])
    if (year < 100) year += 2000
    let day: number
    let monthZero: number
    if (a > 12 && b <= 12) {
      day = a
      monthZero = b - 1
    } else if (b > 12 && a <= 12) {
      monthZero = a - 1
      day = b
    } else if (preferOrder === 'MDY') {
      monthZero = a - 1
      day = b
    } else {
      day = a
      monthZero = b - 1
    }
    if (monthZero >= 0 && monthZero <= 11 && day >= 1 && day <= 31) {
      return { year, month: monthZero, day }
    }
  }

  return null
}

export function formatLocalYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function addDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return formatLocalYmd(new Date(y, (m || 1) - 1, (d || 1) + deltaDays))
}

export function extractTermLabel(text?: string | null): string | null {
  if (!text) return null
  const m = text.match(/\b((?:Fall|Spring|Summer|Winter)(?:\s+Semester)?\s+20\d{2}(?:\s*[-–/]\s*\d{2,4})?)\b/i)
  return m ? m[1].replace(/\s+/g, ' ').trim() : null
}

export interface TermBounds {
  label: string
  season: 'Fall' | 'Spring' | 'Summer' | 'Winter'
  calYear: number
  startDate: string
  endDate: string
}

/**
 * Infers calendar-year date bounds for LUMS PeopleSoft term names.
 * Note: At LUMS, academic year `"2026-27"` means:
 *  - `"Fall Semester 2026-27"`   -> Aug 2026 – Dec 2026
 *  - `"Spring Semester 2026-27"` -> Jan 2027 – May 2027
 *  - `"Summer Semester 2026-27"` -> Jun 2027 – Aug 2027
 */
export function inferTermBounds(termLabel?: string | null): TermBounds | null {
  if (!termLabel) return null
  const m = termLabel.match(/\b(Fall|Spring|Summer|Winter)(?:\s+Semester)?\s+(20\d{2})(?:\s*[-–/]\s*(\d{2,4}))?\b/i)
  if (!m) return null
  const rawSeason = m[1].toLowerCase()
  const season: TermBounds['season'] =
    rawSeason === 'fall' ? 'Fall' : rawSeason === 'spring' ? 'Spring' : rawSeason === 'summer' ? 'Summer' : 'Winter'
  const y1 = Number(m[2])
  const y2 = m[3] ? (m[3].length === 2 ? Math.floor(y1 / 100) * 100 + Number(m[3]) : Number(m[3])) : undefined

  if (season === 'Fall') {
    return { label: termLabel.trim(), season, calYear: y1, startDate: `${y1}-08-18`, endDate: `${y1}-12-23` }
  }
  if (season === 'Spring') {
    const cy = y2 ?? y1
    return { label: termLabel.trim(), season, calYear: cy, startDate: `${cy}-01-11`, endDate: `${cy}-05-25` }
  }
  if (season === 'Summer') {
    const cy = y2 ?? y1
    return { label: termLabel.trim(), season, calYear: cy, startDate: `${cy}-06-01`, endDate: `${cy}-08-14` }
  }
  const cy = y2 ?? y1
  return { label: termLabel.trim(), season, calYear: cy, startDate: `${cy - 1}-12-24`, endDate: `${cy}-01-10` }
}

export function classifyTermRole(
  termLabel?: string | null,
  now: Date = new Date()
): 'current' | 'future' | 'past' | 'unknown' {
  const b = inferTermBounds(termLabel)
  if (!b) return 'unknown'
  const todayYmd = formatLocalYmd(now)
  if (todayYmd > addDaysYmd(b.endDate, 4)) return 'past'
  if (todayYmd < addDaysYmd(b.startDate, -14)) return 'future'
  return 'current'
}

/**
 * Determines whether a weekly `ClassSession` actually meets on `day`:
 * 1) Matches day-of-week (`0..6`).
 * 2) Enforces PeopleSoft `Start/End Date` (`session.startDate` .. `session.endDate`), falling back
 *    to `inferTermBounds(session.term ?? defaultTermName)` for legacy undated cached sessions.
 * 3) Automatically ends regular weekly classes once that semester's Final Exams begin (`allItems`),
 *    so regular lectures never overlap on top of Final Exam blocks or repeat into Winter Break / next semester.
 */
export function isSessionActiveOnDate(
  session: ClassSession,
  day: Date,
  allItems: DeadlineItem[] = [],
  defaultTermName?: string
): boolean {
  if (session.day !== day.getDay()) return false
  const dayYmd = formatLocalYmd(day)
  const isManual = session.id.includes(':manual:')

  let startYmd = session.startDate
  let endYmd = session.endDate
  if (!startYmd && !endYmd && !isManual) {
    const tb = inferTermBounds(session.term ?? defaultTermName)
    if (tb) {
      startYmd = tb.startDate
      endYmd = tb.endDate
    }
  }

  if (startYmd && dayYmd < startYmd) return false
  if (endYmd && dayYmd > endYmd) return false

  // Group Final Exam items into semester exam-week clusters (dates within 25 days of each other)
  const finalDates = allItems
    .filter((i) => i.type === 'exam' && /\bfinal\b/i.test(i.title))
    .map((i) => {
      const dt = new Date(i.due)
      return Number.isNaN(dt.getTime()) ? null : formatLocalYmd(dt)
    })
    .filter((x): x is string => !!x)
    .sort()

  if (finalDates.length > 0 && !isManual) {
    const clusters: { minYmd: string; maxYmd: string }[] = []
    for (const ymd of finalDates) {
      const last = clusters[clusters.length - 1]
      if (!last || ymd > addDaysYmd(last.maxYmd, 25)) {
        clusters.push({ minYmd: ymd, maxYmd: ymd })
      } else if (ymd > last.maxYmd) {
        last.maxYmd = ymd
      }
    }

    for (const cl of clusters) {
      const startedBeforeFinals = startYmd ? startYmd < cl.minYmd : true
      const endsAroundThisTerm = endYmd
        ? endYmd >= addDaysYmd(cl.minYmd, -14) && endYmd <= addDaysYmd(cl.maxYmd, 28)
        : dayYmd <= addDaysYmd(cl.maxYmd, 45)
      if (startedBeforeFinals && endsAroundThisTerm && dayYmd >= cl.minYmd) {
        return false
      }
    }
  }

  return true
}

function parseDateRange(text: string, preferOrder: 'MDY' | 'DMY' = 'DMY'): { startDate: string; endDate: string } | null {
  if (!text) return null
  const tokenRe =
    /\b20\d{2}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[\s\-/]+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s,\-/]*(?:20\d{2}|\d{2})\b|\b\d{1,2}[/-]\d{1,2}[/-](?:20\d{2}|\d{2})\b/gi
  const matches = [...text.matchAll(tokenRe)].map((m) => m[0])
  if (matches.length < 2) return null
  const d1 = parseFlexibleDate(matches[0], preferOrder)
  const d2 = parseFlexibleDate(matches[1], preferOrder)
  if (!d1 || !d2) return null
  const ymd1 = `${d1.year}-${String(d1.month + 1).padStart(2, '0')}-${String(d1.day).padStart(2, '0')}`
  const ymd2 = `${d2.year}-${String(d2.month + 1).padStart(2, '0')}-${String(d2.day).padStart(2, '0')}`
  return ymd1 <= ymd2 ? { startDate: ymd1, endDate: ymd2 } : { startDate: ymd2, endDate: ymd1 }
}

function cleanCourseTitle(raw: string): string {
  const s = raw
    .replace(/\(\s*\d{3,5}\s*\)/g, '')
    .replace(/^\d{3,5}\)?\s*/, '')
    .replace(/\b(?:LEC|LAB|RAC|REC|TUT)\b/g, '')
    .replace(/\(\s*(?:lecture|laboratory|lab|recitation|tutorial|seminar)\s*\)/gi, '')
    .replace(/\b(?:enrolled|dropped|waitlisted|graded|pass\/no\s*pass)\b.*$/i, '')
    .replace(/\b\d+\.\d{2}\b.*$/, '')
    .replace(/\(\s*[SLRT]?\d+[^)]*\)/gi, '')
    .replace(/\bProblem Sol\b/i, 'Problem Solving')
    .replace(/\bwith Differenti\b/i, 'with Differential Equations')
    .replace(/^[\s\-–:|·,()]+|[\s\-–:|·,()]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return /[A-Za-z]{3}/.test(s) ? s : ''
}

function isValidLetterGrade(val: string): boolean {
  return /^([A-DF][+-]?|P|NP|S|U|W|I)$/i.test(val.trim())
}

export interface ZambeelParsedBundle {
  courses: Course[]
  sessions: ClassSession[]
  grades: Grade[]
  items: DeadlineItem[]
  events: CalendarEvent[]
  summary?: ZambeelSummary
}

type TableKind = 'none' | 'exams' | 'assignments' | 'cat_weights' | 'course_grades' | 'gpa_stats' | 'schedule'

/**
 * Universal LUMS Zambeel parser (shared by Desktop & Android):
 * Understands BOTH structured PeopleSoft HTML tables (`__PS_HDR__` / `__PS_ROW__` or tab-separated pastes)
 * AND multi-line text from:
 *  - `My Class Schedule` (`SSR_SSENRL_LIST`) -> Zambeel-only courses, titles, credits/units, sections, instructors, rooms, slots
 *  - `View My Assignments` (`LAM_STDNT_GRADES`) -> Subject-by-subject ongoing marks (Quizzes, Assignments, Labs, Midterms, Projects)
 *  - `View My Grades` (`SSR_SSENRL_GRADE`) -> Official letter grades (`A..F`), Term GPA (`From Enrollment`), CGPA (`Cumulative Total`)
 *  - `My Exam Schedule` (`SSR_SSENRL_EXAM_L`) -> Official Final & Midterm Exam dates, start/end times, and venues
 */
export function parseZambeelBundle(rawText: string, knownCourses: Course[] = []): ZambeelParsedBundle {
  const courseMap = new Map<string, Course>()
  const sessions: ClassSession[] = []
  const grades: Grade[] = []
  const items: DeadlineItem[] = []
  const events: CalendarEvent[] = []
  const seenSessionIds = new Set<string>()
  const seenGradeIds = new Set<string>()
  const seenExamIds = new Set<string>()
  const categoryWeights = new Map<string, number>() // `${courseId}:${categoryLower}` -> weight%

  const dateOrder = detectDateOrder(rawText)
  let termGpa: number | undefined
  let cgpa: number | undefined
  let firstTermSeen: string | undefined
  let currentTermSeen: string | undefined
  let activeTerm: string | undefined
  const courseTermRoles = new Map<string, Set<'current' | 'future' | 'past' | 'unknown'>>()
  const courseCurrentLabel = new Map<string, string>()
  const courseFutureLabel = new Map<string, string>()

  const updateActiveTerm = (text: string) => {
    const lbl = extractTermLabel(text)
    if (!lbl) return
    activeTerm = lbl
    if (!firstTermSeen) firstTermSeen = lbl
    if (classifyTermRole(lbl) === 'current' && !currentTermSeen) {
      currentTermSeen = lbl
    }
  }

  const recordCourseTerm = (courseId: string) => {
    if (!activeTerm) return
    const role = classifyTermRole(activeTerm)
    let set = courseTermRoles.get(courseId)
    if (!set) {
      set = new Set()
      courseTermRoles.set(courseId, set)
    }
    set.add(role)
    if (role === 'current') courseCurrentLabel.set(courseId, activeTerm)
    else if (role === 'future') courseFutureLabel.set(courseId, activeTerm)
  }

  const ensureCourse = (code: string, key: string, candidateTitle?: string, section?: string): Course | undefined => {
    const id = `course:${key}`
    // Do not create brand-new courses from a completed past semester (e.g. when only checking CGPA)
    if (activeTerm && classifyTermRole(activeTerm) === 'past' && !courseMap.has(id)) {
      return undefined
    }
    let c = courseMap.get(id)
    const cleaned = candidateTitle ? cleanCourseTitle(candidateTitle) : ''
    if (!c) {
      const known = knownCourses.find((k) => k.id === id)
      c = {
        id,
        code,
        name: (cleaned.length >= 4 ? cleaned : undefined) ?? known?.name ?? code,
        instructor: known?.instructor,
        credits: known?.credits,
        section: section ?? known?.section,
        officialGrade: known?.officialGrade,
        color: known?.color ?? colorFor(key),
        source: 'zambeel',
        url: known?.url ?? 'https://zambeel.lums.edu.pk'
      }
      courseMap.set(id, c)
    } else {
      if (cleaned.length >= 4 && (c.name === c.code || c.name.length < 4)) c.name = cleaned
      if (section && !c.section) c.section = section
    }
    recordCourseTerm(id)
    return c
  }

  const toPastReleaseIso = (dt: { year: number; month: number; day: number } | null): string | undefined => {
    if (!dt) return undefined
    const cand = new Date(dt.year, dt.month, dt.day, 12, 0, 0)
    const ms = cand.getTime()
    if (Number.isNaN(ms) || ms > Date.now()) return undefined
    return cand.toISOString()
  }

  const addOfficialLetterGrade = (c: Course, rawLetter: string) => {
    const letter = rawLetter.trim().toUpperCase()
    if (!isValidLetterGrade(letter)) return
    c.officialGrade = letter
    const gid = `zam-lg-${c.id}`
    if (seenGradeIds.has(gid)) return
    seenGradeIds.add(gid)
    const gp = LUMS_GRADE_POINTS[letter]
    grades.push({
      id: gid,
      courseId: c.id,
      title: 'Official Course Grade (Zambeel)',
      score: gp !== undefined ? gp : null,
      max: 4,
      letterGrade: letter,
      releasedAt: '',
      source: 'zambeel',
      url: 'https://zambeel.lums.edu.pk'
    })
  }

  const addSubjectAssessmentGrade = (
    c: Course,
    title: string,
    score: number,
    max: number,
    opts?: { category?: string; weight?: number; releasedIso?: string }
  ) => {
    const cleanTitle = title.replace(/\s+/g, ' ').trim()
    if (!cleanTitle || /^(total|overall|sum|course\s+total)$/i.test(cleanTitle)) return
    if (Number.isNaN(score) || Number.isNaN(max) || max <= 0 || score < 0 || score > max * 1.5) return
    const gid = `zam-cg-${shortHash(`${c.id}-${cleanTitle.toLowerCase()}`)}`
    const catLabel = opts?.category && !cleanTitle.toLowerCase().includes(opts.category.toLowerCase().slice(0, 4))
      ? `${cleanTitle} (${opts.category})`
      : cleanTitle
    // Skip ungraded 0.00 PeopleSoft placeholders for upcoming Finals, Attendance, or Reflections
    if (score === 0 && /\b(final|fnlexam|attnd|attendance|reflections)\b/i.test(catLabel)) return
    const existingIdx = grades.findIndex((g) => g.id === gid)
    const entry: Grade = {
      id: gid,
      courseId: c.id,
      title: catLabel,
      score,
      max,
      weight: opts?.weight,
      releasedAt: opts?.releasedIso ?? '',
      source: 'zambeel',
      url: 'https://zambeel.lums.edu.pk'
    }
    if (existingIdx >= 0) {
      grades[existingIdx] = entry
    } else {
      seenGradeIds.add(gid)
      grades.push(entry)
    }
  }

  const addExamEntry = (
    c: Course,
    dt: { year: number; month: number; day: number },
    start24: string,
    end24: string,
    examKind: string,
    venue?: string
  ) => {
    const [sh, sm] = start24.split(':').map(Number)
    const [eh, em] = end24.split(':').map(Number)
    const startDt = new Date(dt.year, dt.month, dt.day, sh, sm, 0)
    const endDt = new Date(dt.year, dt.month, dt.day, eh, em, 0)
    if (Number.isNaN(startDt.getTime())) return
    const cleanVenue = venue && !/^(tba|tbd|none|-|n\/a|assigned)$/i.test(venue.trim()) ? venue.trim() : undefined
    const dateKey = `${dt.year}-${String(dt.month + 1).padStart(2, '0')}-${String(dt.day).padStart(2, '0')}`
    const eid = `zam-exam-${shortHash(`${c.id}-${examKind}-${dateKey}`)}`
    if (seenExamIds.has(eid)) return
    seenExamIds.add(eid)
    items.push({
      id: eid,
      courseId: c.id,
      title: cleanVenue ? `${examKind} · ${cleanVenue}` : examKind,
      type: 'exam',
      due: startDt.toISOString(),
      source: 'zambeel',
      url: 'https://zambeel.lums.edu.pk',
      description: cleanVenue ? `Exam Venue: ${cleanVenue}` : 'Synced from Zambeel Exam Schedule'
    })
    events.push({
      id: `${eid}-ev`,
      courseId: c.id,
      title: `${c.code} ${examKind}`,
      start: startDt.toISOString(),
      end: Number.isNaN(endDt.getTime()) ? startDt.toISOString() : endDt.toISOString(),
      location: cleanVenue,
      source: 'zambeel',
      url: 'https://zambeel.lums.edu.pk'
    })
  }

  // Global regexes for Term Name & explicit GPA labels (allowing newlines between label and value!)
  for (const m of rawText.matchAll(/\b((?:Fall|Spring|Summer|Winter)(?:\s+Semester)?\s+20\d{2}(?:\s*[-–/]\s*\d{2,4})?)\b/gi)) {
    const lbl = m[1].replace(/\s+/g, ' ').trim()
    if (!firstTermSeen) firstTermSeen = lbl
    if (classifyTermRole(lbl) === 'current' && !currentTermSeen) currentTermSeen = lbl
  }

  const tgpaMatch = rawText.match(/\b(?:Term|Semester)\s+GPA\s*[:\t\r\n ]+\s*([0-4]\.\d{1,3})\b/i)
  if (tgpaMatch && parseFloat(tgpaMatch[1]) > 0) termGpa = parseFloat(tgpaMatch[1])

  const cgpaMatch =
    rawText.match(/\b(?:Cumulative|Cum\.?|Overall|Combined)\s+GPA\s*[:\t\r\n ]+\s*([0-4]\.\d{1,3})\b/i) ||
    rawText.match(/\bCGPA\s*[:\t\r\n ]+\s*([0-4]\.\d{1,3})\b/i)
  if (cgpaMatch && parseFloat(cgpaMatch[1]) > 0) cgpa = parseFloat(cgpaMatch[1])

  const timeRangeRe =
    /((?:(?:Mo|Tu|We|Th|Fr|Sa|Su|Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z,/ -]*)+)?\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)\s*(?:-|–|to)\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i

  const rawLines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\u00A0/g, ' ').trim())
    .filter(Boolean)

  let currentCourse: Course | undefined
  let currentCourseDropped = false
  const confirmedEnrolledCourses = new Set<string>()
  let currentKind: ClassSession['kind'] = 'lecture'
  let pendingStart: string | null = null
  let pendingEnd: string | null = null
  let inExamContext = false
  let inStudentCenter = false
  let inGradesOrAssignments = false
  let pendingExamDate: { year: number; month: number; day: number; lineIdx: number } | null = null
  let pendingExamKind = 'Final Exam'

  const pushDeduplicatedSession = (cand: ClassSession) => {
    if (seenSessionIds.has(cand.id)) return
    const dup = sessions.find(
      (ex) =>
        ex.courseId === cand.courseId &&
        ex.day === cand.day &&
        ex.start === cand.start &&
        ex.end === cand.end &&
        ((ex.term && cand.term && ex.term.toLowerCase() === cand.term.toLowerCase()) ||
          (ex.startDate &&
            cand.startDate &&
            ex.endDate &&
            cand.endDate &&
            ex.startDate <= cand.endDate &&
            cand.startDate <= ex.endDate))
    )
    if (dup) {
      if (!dup.location && cand.location) dup.location = cand.location
      return
    }
    seenSessionIds.add(cand.id)
    sessions.push(cand)
  }

  // Structured table state (`__PS_HDR__` / `__PS_ROW__` or tab-separated pastes)
  let tableKind: TableKind = 'none'
  let tableHeaders: string[] = []

  const classifyHeaders = (hdrs: string[]): TableKind => {
    const joined = hdrs.join(' | ').toLowerCase()
    if (/\bexam\b/.test(joined) || (/\bschedule\b/.test(joined) && /\bdate\b/.test(joined) && /\b(class|course|room|location)\b/.test(joined))) {
      return 'exams'
    }
    if (
      /\b(assignment|activity|assessment|item|deliverable)\b/.test(joined) &&
      /\b(grade|score|points|marks|earned|out\s*of|max)\b/.test(joined)
    ) {
      return 'assignments'
    }
    if (/\bcategory\b/.test(joined) && /\bweight\b/.test(joined)) {
      return 'cat_weights'
    }
    if (/\bstatistics\b/.test(joined) || (hdrs.some((h) => /^gpa$/i.test(h)) && /\bunits\b/.test(joined))) {
      return 'gpa_stats'
    }
    if (/\b(units|credits)\b/.test(joined) && /\b(grade|grading|status)\b/.test(joined)) {
      return 'course_grades'
    }
    if (/\b(days|times|days\s*&\s*times)\b/.test(joined) && /\b(room|instructor)\b/.test(joined)) {
      return 'schedule'
    }
    return 'none'
  }

  const findCol = (re: RegExp): number => tableHeaders.findIndex((h) => re.test(h))

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i]

    // Handle explicit term markers injected by crawler (`__PS_TERM__\t<label>`)
    if (rawLine.startsWith('__PS_TERM__\t')) {
      updateActiveTerm(rawLine.slice('__PS_TERM__\t'.length).trim())
      currentCourse = undefined
      currentCourseDropped = false
      tableKind = 'none'
      continue
    }

    // Handle explicit page/subject banners from PeopleSoft DOM
    if (rawLine.startsWith('__PS_BANNER__\t')) {
      const bannerText = rawLine.slice('__PS_BANNER__\t'.length).trim()
      updateActiveTerm(bannerText)
      if (/\bstudent\s+center\b/i.test(bannerText)) {
        inStudentCenter = true
        inGradesOrAssignments = false
        if (currentTermSeen) activeTerm = currentTermSeen
      } else if (/\b(?:view\s+my\s+grades|view\s+(?:my\s+)?assignments)\b/i.test(bannerText)) {
        inStudentCenter = false
        inGradesOrAssignments = true
        if (!extractTermLabel(bannerText) && currentTermSeen) activeTerm = currentTermSeen
      } else if (/\b(?:my\s+class\s+schedule|my\s+exam\s+schedule)\b/i.test(bannerText)) {
        inStudentCenter = false
        inGradesOrAssignments = false
      }
      if (/\b(?:my\s+)?exam\s+schedule\b/i.test(bannerText)) inExamContext = true
      if (/\b(?:my\s+class\s+schedule|view\s+my\s+grades|view\s+(?:my\s+)?assignments)\b/i.test(bannerText)) inExamContext = false
      const pc = parseZambeelCourseCode(bannerText)
      if (pc) {
        currentCourse = ensureCourse(pc.code, pc.key, pc.afterCode, pc.section)
        currentCourseDropped = false
      }
      continue
    }

    // Handle structured table header rows (`__PS_HDR__` or tab-separated header lines)
    if (rawLine.startsWith('__PS_HDR__\t') || (!rawLine.startsWith('__PS_ROW__\t') && rawLine.includes('\t'))) {
      const cells = (rawLine.startsWith('__PS_HDR__\t') ? rawLine.slice('__PS_HDR__\t'.length) : rawLine)
        .split('\t')
        .map((c) => c.trim())
      const candidateKind = classifyHeaders(cells)
      if (rawLine.startsWith('__PS_HDR__\t') || candidateKind !== 'none') {
        tableHeaders = cells
        tableKind = candidateKind
        if (tableKind === 'exams') inExamContext = true
        continue
      }
    }

    // Handle structured table data rows (`__PS_ROW__` or tab-separated pasted rows)
    if (rawLine.startsWith('__PS_ROW__\t') || (tableKind !== 'none' && rawLine.includes('\t'))) {
      const cells = (rawLine.startsWith('__PS_ROW__\t') ? rawLine.slice('__PS_ROW__\t'.length) : rawLine)
        .split('\t')
        .map((c) => c.trim())

      if (tableKind === 'exams') {
        const classIdx = findCol(/^(class|course)/i)
        const descrIdx = findCol(/^(description|title|course\s*title)/i)
        const typeIdx = findCol(/type/i)
        const dateIdx = findCol(/date/i)
        const schedIdx = findCol(/^(schedule|time|exam\s*time)/i)
        const roomIdx = findCol(/^(room|location|facility|venue|hall)/i)

        const rowJoined = cells.join('  ')
        const pc = parseZambeelCourseCode(classIdx >= 0 ? cells[classIdx] || rowJoined : rowJoined)
        const c = pc ? ensureCourse(pc.code, pc.key, descrIdx >= 0 ? cells[descrIdx] : pc.afterCode, pc.section) : currentCourse
        if (c) {
          currentCourse = c
          const dt = parseFlexibleDate(dateIdx >= 0 ? cells[dateIdx] || rowJoined : rowJoined, dateOrder)
          const tmText = schedIdx >= 0 ? cells[schedIdx] || rowJoined : rowJoined
          const tm = tmText.match(/(\d{1,2}:\d{2}\s*(?:AM|PM)?)\s*(?:-|–|to)\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i)
          if (dt) {
            const st24 = tm ? to24h(tm[1]) ?? '09:00' : '09:00'
            const en24 = tm ? to24h(tm[2]) ?? '12:00' : '12:00'
            const rawType = typeIdx >= 0 ? cells[typeIdx] : rowJoined
            const examKind = /\bmid\s*-?term|mid\b/i.test(rawType) ? 'Midterm Exam' : 'Final Exam'
            const room = roomIdx >= 0 ? cells[roomIdx] : undefined
            addExamEntry(c, dt, st24, en24, examKind, room)
          }
        }
        continue
      }

      if (tableKind === 'cat_weights' && currentCourse) {
        const catIdx = findCol(/category/i)
        const wtIdx = findCol(/weight/i)
        if (catIdx >= 0 && wtIdx >= 0 && cells[catIdx] && cells[wtIdx]) {
          const w = parseFloat(cells[wtIdx].replace('%', ''))
          if (!Number.isNaN(w) && w > 0) {
            categoryWeights.set(`${currentCourse.id}:${cells[catIdx].toLowerCase()}`, w)
          }
        }
        continue
      }

      if (tableKind === 'assignments') {
        if (cells.length < 4) {
          tableKind = 'none'
        } else {
          // Check if row itself starts with a course code, otherwise attach to currentCourse
          const pc = parseZambeelCourseCode(cells[0] || '')
          const c = pc ? ensureCourse(pc.code, pc.key, pc.afterCode, pc.section) : currentCourse
          if (c) {
            const titleIdx = findCol(/^(assignment|activity|assessment|item|deliverable|description)/i)
            const catIdx = findCol(/^category/i)
            const scoreIdx = findCol(/^(grade|score|points|marks|earned)$/i)
            const maxIdx = findCol(/^(out\s*of|max|maximum|total\s*points|possible)/i)
            const explicitDueIdx = findCol(/^due/i)
            const beginIdx = findCol(/^begin/i)
            const dueIdx = explicitDueIdx >= 0 ? explicitDueIdx : findCol(/date/i)
            const wtIdx = findCol(/weight/i)

            const aTitle = (titleIdx >= 0 ? cells[titleIdx] : cells[1] || cells[0]) || ''
            const cat = (catIdx >= 0 ? cells[catIdx] : undefined) || undefined
            const rawScore = (scoreIdx >= 0 ? cells[scoreIdx] : '') || ''
            const rawMax = (maxIdx >= 0 ? cells[maxIdx] : '') || ''

            // Support both separate `Grade` + `Out of` columns AND combined `18.5 / 20` inside `Grade`
            let scoreNum = NaN
            let maxNum = NaN
            const slashMatch = rawScore.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/)
            if (slashMatch) {
              scoreNum = parseFloat(slashMatch[1])
              maxNum = parseFloat(slashMatch[2])
            } else if (/^\d+(?:\.\d+)?$/.test(rawScore) && /^\d+(?:\.\d+)?$/.test(rawMax)) {
              scoreNum = parseFloat(rawScore)
              maxNum = parseFloat(rawMax)
            }

            if (aTitle && !Number.isNaN(scoreNum) && !Number.isNaN(maxNum) && maxNum > 0) {
              const rawWt = (wtIdx >= 0 ? cells[wtIdx] : '') || ''
              let wt = rawWt ? parseFloat(rawWt.replace('%', '')) : undefined
              if (wt === undefined || Number.isNaN(wt)) wt = undefined
              const rawDue = (dueIdx >= 0 ? cells[dueIdx] : '') || ''
              const rawBegin = (beginIdx >= 0 ? cells[beginIdx] : '') || ''
              const dueDt = rawDue ? parseFlexibleDate(rawDue, dateOrder) : null
              const beginDt = rawBegin ? parseFlexibleDate(rawBegin, dateOrder) : null
              const relIso = toPastReleaseIso(dueDt) ?? toPastReleaseIso(beginDt)
              addSubjectAssessmentGrade(c, aTitle, scoreNum, maxNum, { category: cat, weight: wt, releasedIso: relIso })
            }
          }
          continue
        }
      }

      if (tableKind === 'course_grades') {
        const statusIdx = findCol(/^status$/i)
        const classIdx = findCol(/^(class|course)/i)
        const descrIdx = findCol(/^(description|title)/i)
        const unitsIdx = findCol(/^(units|credits)$/i)
        const gradeIdx = findCol(/^(grade|official\s*grade)$/i)

        const statusVal = statusIdx >= 0 ? (cells[statusIdx] || '').trim() : ''
        if (/^(dropped|withdrawn|cancelled)\b/i.test(statusVal)) {
          currentCourseDropped = true
          if (currentCourse && !confirmedEnrolledCourses.has(currentCourse.id)) {
            courseMap.delete(currentCourse.id)
          }
          continue
        }
        if (/^(enrolled|wait\s*list)/i.test(statusVal)) {
          currentCourseDropped = false
        }

        const pc = classIdx >= 0 ? parseZambeelCourseCode(cells[classIdx] || '') : null
        const c = pc ? ensureCourse(pc.code, pc.key, descrIdx >= 0 ? cells[descrIdx] : pc.afterCode, pc.section) : currentCourse
        if (c) {
          currentCourse = c
          confirmedEnrolledCourses.add(c.id)
          if (unitsIdx >= 0 && /^\d+(?:\.\d+)?$/.test(cells[unitsIdx] || '')) {
            const u = parseFloat(cells[unitsIdx])
            if (u > 0) c.credits = u
          }
          if (gradeIdx >= 0 && cells[gradeIdx] && isValidLetterGrade(cells[gradeIdx])) {
            addOfficialLetterGrade(c, cells[gradeIdx])
          }
        }
        continue
      }

      if (tableKind === 'gpa_stats') {
        const exactGpaIdx = findCol(/^gpa$/i)
        const gpaIdx = exactGpaIdx >= 0 ? exactGpaIdx : tableHeaders.length - 1
        const rowLabel = cells[0] || ''
        const gpaCell = cells[gpaIdx] ?? cells[cells.length - 1]
        if (gpaCell && /^[0-4]\.\d{1,3}$/.test(gpaCell)) {
          const val = parseFloat(gpaCell)
          if (val > 0) {
            if (/from\s+enrollment|term\s+total|current\s+term|semester/i.test(rowLabel)) termGpa = val
            else if (/cumulative|combined|overall/i.test(rowLabel)) cgpa = val
          }
        }
        continue
      }

      if (tableKind === 'schedule' && currentCourse) {
        if (currentCourseDropped) continue
        const dayTimeIdx = findCol(/days|times/i)
        const roomIdx = findCol(/room|location/i)
        const instIdx = findCol(/instructor/i)
        const compIdx = findCol(/component/i)
        const secIdx = findCol(/section/i)
        const datesIdx = findCol(/start\s*\/?\s*end|meeting\s*dates?|dates?/i)
        if (secIdx >= 0 && cells[secIdx] && !currentCourse.section) {
          const sm = cells[secIdx].match(/^([SLRT]\d{1,2}|0?\d{1,2})\b/i)
          if (sm) currentCourse.section = sm[1].toUpperCase()
        }
        if (instIdx >= 0 && cells[instIdx] && !currentCourse.instructor && !/^(tba|staff|to be announced)$/i.test(cells[instIdx])) {
          const rawInst = cells[instIdx].split(',')[0].trim()
          if (rawInst && rawInst.length <= 45) currentCourse.instructor = rawInst
        }
        const compStr = compIdx >= 0 ? cells[compIdx] : ''
        const kind: ClassSession['kind'] = /\blab/i.test(compStr)
          ? 'lab'
          : /\brecitation/i.test(compStr)
            ? 'recitation'
            : /\btutorial/i.test(compStr)
              ? 'tutorial'
              : currentKind
        const parsedRange = parseDateRange(datesIdx >= 0 ? cells[datesIdx] || '' : cells.join(' '), dateOrder)
        const fallbackBounds = inferTermBounds(activeTerm)
        const startDate = parsedRange?.startDate ?? fallbackBounds?.startDate
        const endDate = parsedRange?.endDate ?? fallbackBounds?.endDate
        const dtStr = dayTimeIdx >= 0 ? cells[dayTimeIdx] : cells.join(' ')
        const tm = dtStr.match(timeRangeRe)
        if (tm) {
          const days = parseDays(tm[1] || dtStr)
          const st = to24h(tm[2])
          const en = to24h(tm[3])
          const rm = roomIdx >= 0 && cells[roomIdx] && !/^(tba|tbd|-)$/i.test(cells[roomIdx]) ? cells[roomIdx] : undefined
          if (days.length > 0 && st && en) {
            for (const d of days) {
              const id = `zam-${shortHash(`${currentCourse.id}-${d}-${st}-${en}-${startDate ?? activeTerm ?? ''}`)}`
              pushDeduplicatedSession({
                id,
                courseId: currentCourse.id,
                day: d,
                start: st,
                end: en,
                location: rm,
                kind,
                startDate,
                endDate,
                term: activeTerm
              })
            }
          }
        }
        continue
      }

      // Fallback for unheadered `__PS_ROW__`: check for Current Overall Grade, GPA stats, Exam row, or Grade row!
      const joinedRow = cells.join('   ')
      if (currentCourse && cells.some((x) => /current\s+overall\s+grade/i.test(x))) {
        const pctCell = [...cells].reverse().find((x) => /^\d{1,3}(?:\.\d{1,2})?$/.test(x))
        if (pctCell) {
          const v = parseFloat(pctCell)
          if (v > 0 && v <= 110) currentCourse.zambeelStanding = v
        }
        continue
      }
      if (/^(from\s+enrollment|cumulative\s+total)\b/i.test(cells[0] || '')) {
        const lastGpa = [...cells].reverse().find((x) => /^[0-4]\.\d{2,3}$/.test(x))
        if (lastGpa && parseFloat(lastGpa) > 0) {
          if (/from\s+enrollment/i.test(cells[0])) termGpa = parseFloat(lastGpa)
          else cgpa = parseFloat(lastGpa)
        }
        continue
      }
      // Let unheadered rows also fall through as space-joined text for line-by-line heuristics below!
      rawLines[i] = joinedRow
    }

    const line = rawLines[i]
    if (line.startsWith('__PS_')) continue

    if (extractTermLabel(line) && line.length <= 120) {
      updateActiveTerm(line)
    }

    if (/\b(?:my\s+)?exam\s+schedule\b/i.test(line)) {
      inExamContext = true
      tableKind = 'none'
    }
    if (/\b(?:my\s+class\s+schedule|view\s+my\s+grades|view\s+my\s+assignments|view\s+assignments\s+and\s+grades)\b/i.test(line)) {
      inExamContext = false
      tableKind = 'none'
    }

    // PeopleSoft "Current Overall Grade" on View My Assignments: e.g. "Current Overall Grade" followed by "79.10"
    if (currentCourse && /\bcurrent\s+overall\s+grade\b/i.test(line)) {
      const inlineNum = line.match(/\bcurrent\s+overall\s+grade\s*[:\t ]*\s*(\d{1,3}(?:\.\d{1,2})?)\b/i)
      const nextNum = !inlineNum && i + 1 < rawLines.length ? rawLines[i + 1].match(/^(\d{1,3}(?:\.\d{1,2})?)$/) : null
      const vStr = inlineNum?.[1] ?? nextNum?.[1]
      if (vStr) {
        const v = parseFloat(vStr)
        if (v > 0 && v <= 110) currentCourse.zambeelStanding = v
      }
      const m = line.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/)
      if (m && grades.filter((g) => g.courseId === currentCourse!.id && !g.letterGrade).length === 0) {
        addSubjectAssessmentGrade(currentCourse, 'Zambeel Overall Standing', parseFloat(m[1]), parseFloat(m[2]))
      }
    }

    // PeopleSoft "From Enrollment" / "Cumulative Total" plain-text fallback
    if (/^from\s+enrollment\b/i.test(line) || /^cumulative\s+total\b/i.test(line)) {
      const nums = [...line.matchAll(/\b([0-4]\.\d{2,3})\b/g)].map((m) => parseFloat(m[1]))
      const val = nums[nums.length - 1]
      if (val && val > 0) {
        if (/^from\s+enrollment/i.test(line) && termGpa === undefined) termGpa = val
        if (/^cumulative\s+total/i.test(line) && cgpa === undefined) cgpa = val
      }
    }

    // 1) Detect single-line tabular Grade or Exam rows starting with a Course Code
    const parsedCode = parseZambeelCourseCode(line)
    if (parsedCode) {
      const gradeRowMatch = line.match(
        /\b([A-Za-z]{2,5})\s*[-–_]?\s*(\d{3,4}[A-Za-z]?)\s+(.+?)\s+(\d\.\d{2})\s+(?:(?:Graded|Pass\/No\s*Pass|Audit|In\s*Progress|[A-Za-z ]+?)\s+)?([A-DF][+-]?|P|NP|S|U|W|I)(?:\s+\d+\.\d{2,3})?\s*$/i
      )
      if (gradeRowMatch) {
        const c = ensureCourse(
          `${gradeRowMatch[1].toUpperCase()} ${gradeRowMatch[2].toUpperCase()}`,
          `${gradeRowMatch[1].toUpperCase()}${gradeRowMatch[2].toUpperCase()}`,
          gradeRowMatch[3]
        )
        if (c) {
          const units = parseFloat(gradeRowMatch[4])
          if (units > 0) c.credits = units
          addOfficialLetterGrade(c, gradeRowMatch[5])
        }
        currentCourse = c
        continue
      }

      // Single-line Exam Schedule row
      const examDateOnLine = parseFlexibleDate(line, dateOrder)
      const examTimeOnLine = line.match(/(\d{1,2}:\d{2}\s*(?:AM|PM)?)\s*(?:-|–|to)\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i)
      if ((inExamContext || /\b(final|mid\s*-?term)\s*(?:exam)?\b/i.test(line)) && examDateOnLine && examTimeOnLine) {
        const c = ensureCourse(parsedCode.code, parsedCode.key, parsedCode.afterCode, parsedCode.section)
        currentCourse = c
        if (c) {
          const st24 = to24h(examTimeOnLine[1]) ?? '09:00'
          const en24 = to24h(examTimeOnLine[2]) ?? '12:00'
          const examKind = /\bmid\s*-?term\b/i.test(line) ? 'Midterm Exam' : 'Final Exam'
          const afterTime = line
            .slice((examTimeOnLine.index ?? 0) + examTimeOnLine[0].length)
            .replace(/^[\s\-–|,·:]+/, '')
            .trim()
          addExamEntry(c, examDateOnLine, st24, en24, examKind, afterTime)
        }
        pendingExamDate = null
        continue
      }

      // Standard course header line (e.g. "CS 100 - Computational Problem Solving" or "BIO 101-S1")
      let candidateName = parsedCode.afterCode
      if (!candidateName && i + 1 < rawLines.length && !rawLines[i + 1].startsWith('__PS_') && !parseZambeelCourseCode(rawLines[i + 1]) && !timeRangeRe.test(rawLines[i + 1])) {
        const nextL = rawLines[i + 1]
        if (
          !/^(status|units|grading|grade|class\s+nbr|section|component|days|room|instructor|enrolled|final|midterm)\b/i.test(nextL) &&
          !parseFlexibleDate(nextL, dateOrder) &&
          nextL.length >= 4 &&
          nextL.length <= 65
        ) {
          candidateName = nextL
        }
      }
      currentCourse = ensureCourse(parsedCode.code, parsedCode.key, candidateName, parsedCode.section)
      currentCourseDropped = false
      pendingExamDate = null
    }

    if (/^(dropped|withdrawn)\b/i.test(line)) {
      currentCourseDropped = true
      if (currentCourse && !confirmedEnrolledCourses.has(currentCourse.id)) {
        courseMap.delete(currentCourse.id)
      }
      continue
    }
    if (/^enrolled\b/i.test(line) && currentCourse) {
      currentCourseDropped = false
      confirmedEnrolledCourses.add(currentCourse.id)
    }

    if (!currentCourse || currentCourseDropped) continue

    // 2) Multi-line Exam Schedule detection (when course code, date, time, and room are on separate lines!)
    if (/\bmid\s*-?term\b/i.test(line)) pendingExamKind = 'Midterm Exam'
    else if (/\bfinal(?:\s+exam)?\b/i.test(line)) pendingExamKind = 'Final Exam'

    if (inExamContext || /\b(final|mid\s*-?term)\s+exam\b/i.test(line)) {
      const dtOnLine = parseFlexibleDate(line, dateOrder)
      if (dtOnLine && !/\b(start\/end\s+date|meeting\s+dates|\d{1,2}[/-]\d{1,2}[/-]20\d{2}\s*-\s*\d{1,2}[/-]\d{1,2}[/-]20\d{2})\b/i.test(line)) {
        pendingExamDate = { ...dtOnLine, lineIdx: i }
        const tmSame = line.match(/(\d{1,2}:\d{2}\s*(?:AM|PM)?)\s*(?:-|–|to)\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i)
        if (tmSame) {
          const st24 = to24h(tmSame[1]) ?? '09:00'
          const en24 = to24h(tmSame[2]) ?? '12:00'
          const afterT = line.slice((tmSame.index ?? 0) + tmSame[0].length).replace(/^[\s\-–|,·:]+/, '').trim()
          const nextRoom =
            !afterT && i + 1 < rawLines.length && !parseZambeelCourseCode(rawLines[i + 1]) && !parseFlexibleDate(rawLines[i + 1], dateOrder)
              ? rawLines[i + 1]
              : afterT
          addExamEntry(currentCourse, dtOnLine, st24, en24, pendingExamKind, nextRoom)
          pendingExamDate = null
          continue
        }
      } else if (pendingExamDate && i - pendingExamDate.lineIdx <= 3) {
        const tmFollow = line.match(/(\d{1,2}:\d{2}\s*(?:AM|PM)?)\s*(?:-|–|to)\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i)
        if (tmFollow) {
          const st24 = to24h(tmFollow[1]) ?? '09:00'
          const en24 = to24h(tmFollow[2]) ?? '12:00'
          const afterT = line.slice((tmFollow.index ?? 0) + tmFollow[0].length).replace(/^[\s\-–|,·:]+/, '').trim()
          const nextRoom =
            !afterT &&
            i + 1 < rawLines.length &&
            !rawLines[i + 1].startsWith('__PS_') &&
            !parseZambeelCourseCode(rawLines[i + 1]) &&
            !parseFlexibleDate(rawLines[i + 1], dateOrder) &&
            rawLines[i + 1].length <= 45
              ? rawLines[i + 1]
              : afterT
          addExamEntry(currentCourse, pendingExamDate, st24, en24, pendingExamKind, nextRoom)
          pendingExamDate = null
          continue
        }
      }
    }

    // 3) Multi-line metadata under currentCourse (Units / Credits, Section, Instructor, Official Grade)
    const unitsInline = line.match(/^(?:Units|Credits?)\s*[:\t ]*\s*(\d(?:\.\d{1,2})?)$/i)
    if (unitsInline) {
      const u = parseFloat(unitsInline[1])
      if (u > 0 && (!currentCourse.credits || u > currentCourse.credits)) currentCourse.credits = u
    } else if (/^(?:Units|Credits?)$/i.test(line) && i + 1 < rawLines.length && /^\d(?:\.\d{1,2})?$/.test(rawLines[i + 1])) {
      const u = parseFloat(rawLines[i + 1])
      if (u > 0 && (!currentCourse.credits || u > currentCourse.credits)) currentCourse.credits = u
    }

    const secMatch =
      line.match(/\bSection\s*[:\t ]+\s*([SLRT]\d{1,2}|0?\d{1,2})\b/i) ||
      line.match(/^([SLRT]\d{1,2})\s*[-–]\s*(?:Lecture|Laboratory|Lab|Recitation|Tutorial)/i)
    if (secMatch && (!currentCourse.section || !/^([SLRT]\d{1,2}|0?\d{1,2})$/i.test(currentCourse.section))) {
      currentCourse.section = secMatch[1].toUpperCase()
    }

    if (/^Instructor\s*:?$/i.test(line) && i + 1 < rawLines.length) {
      const inst = rawLines[i + 1].replace(/,\s*$/, '').trim()
      if (inst && !/^tba|staff|to be announced$/i.test(inst) && inst.length <= 50) {
        currentCourse.instructor = inst
      }
    } else {
      const instInline = line.match(/^Instructor\s*:\s*(.+)$/i)
      if (instInline) {
        const inst = instInline[1].replace(/,\s*$/, '').trim()
        if (inst && !/^tba|staff|to be announced$/i.test(inst) && inst.length <= 50) {
          currentCourse.instructor = inst
        }
      }
    }

    const gradeInline = line.match(/^(?:Official\s+)?Grade\s*[:\t ]+\s*([A-DF][+-]?|P|NP|S|U|W)$/i)
    const gradeNext = /^Grade$/i.test(line) && i + 1 < rawLines.length ? rawLines[i + 1].match(/^([A-DF][+-]?|P|NP|S|U|W)$/) : null
    const foundLetter = gradeInline?.[1] ?? gradeNext?.[1]
    if (foundLetter) {
      addOfficialLetterGrade(currentCourse, foundLetter)
    }

    // 4) Component / Assessment marks inside Zambeel (supports slash "18.5 / 20" OR space-separated "Quiz 1  Quizzes  18.50  20.00")
    const compSlash = line.match(
      /^([A-Za-z][A-Za-z0-9 #()&:_-]{1,42}?)\s+(\d+(?:\.\d+)?)\s*(?:\/|out\s+of)\s*(\d+(?:\.\d+)?)(?:\s+(\d+(?:\.\d+)?)\s*%)?$/i
    )
    if (compSlash && !parseFlexibleDate(compSlash[1], dateOrder)) {
      addSubjectAssessmentGrade(currentCourse, compSlash[1], parseFloat(compSlash[2]), parseFloat(compSlash[3]), {
        weight: compSlash[4] ? parseFloat(compSlash[4]) : undefined
      })
    } else {
      const compCols = line.match(
        /^(?:(\d{1,2}[/-]\d{1,2}[/-]20\d{2})\s+)?((?:Quiz|Assignment|Mid\s*-?term|Final|Lab|Project|Homework|HW|Presentation|Attendance|Test|Viva|CP|Class\s+Participation|Worksheet|Problem\s+Set|PSET)[^0-9\n]{0,25}\d*)\s+(?:([A-Za-z ]{3,20})\s+)?(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s+(\d+(?:\.\d+)?)\s*%?)?$/i
      )
      if (compCols) {
        const dt = compCols[1] ? parseFlexibleDate(compCols[1], dateOrder) : null
        addSubjectAssessmentGrade(currentCourse, compCols[2], parseFloat(compCols[4]), parseFloat(compCols[5]), {
          category: compCols[3]?.trim(),
          weight: compCols[6] ? parseFloat(compCols[6]) : undefined,
          releasedIso: toPastReleaseIso(dt)
        })
      }
    }

    // 5) Component kind & weekly timetable sessions
    if (/\b(laboratory|lab)\b/i.test(line)) currentKind = 'lab'
    else if (/\brecitation\b/i.test(line)) currentKind = 'recitation'
    else if (/\btutorial\b/i.test(line)) currentKind = 'tutorial'
    else if (/\blecture\b/i.test(line)) currentKind = 'lecture'

    const tm = line.match(timeRangeRe)
    const skipPlainSchedule = inExamContext || inGradesOrAssignments || (inStudentCenter && sessions.length > 0)
    if (tm && !skipPlainSchedule) {
      if (parseFlexibleDate(line, dateOrder) && /\b(final|mid\s*-?term|exam)\b/i.test(line)) continue

      const dayPart = tm[1] || rawLines[i - 1] || line
      const days = parseDays(dayPart)
      const start = to24h(tm[2])
      const end = to24h(tm[3])
      if (days.length > 0 && start && end) {
        const afterTime = line
          .slice((tm.index ?? 0) + tm[0].length)
          .replace(/^[\s\-–|,·:]+/, '')
          .trim()
        let location: string | undefined = afterTime && !parseDateRange(afterTime, dateOrder) ? afterTime : undefined
        if (!location && i + 1 < rawLines.length && !rawLines[i + 1].startsWith('__PS_')) {
          const nextLine = rawLines[i + 1]
          if (
            !parseZambeelCourseCode(nextLine) &&
            !timeRangeRe.test(nextLine) &&
            !parseDateRange(nextLine, dateOrder) &&
            !/^(status|enrolled|units|grading|deadlines|class\s+nbr|section|component|instructor|grade)\b/i.test(nextLine) &&
            nextLine.length <= 42
          ) {
            location = nextLine
          }
        }
        if (location && /^tba|tbd|none|-$/i.test(location)) location = undefined

        let nearbyRange: { startDate: string; endDate: string } | null = parseDateRange(line, dateOrder)
        for (let k = i + 1; !nearbyRange && k <= Math.min(rawLines.length - 1, i + 3); k++) {
          if (parseZambeelCourseCode(rawLines[k])) break
          nearbyRange = parseDateRange(rawLines[k], dateOrder)
        }
        const fbBounds = inferTermBounds(activeTerm)
        const sStart = nearbyRange?.startDate ?? fbBounds?.startDate
        const sEnd = nearbyRange?.endDate ?? fbBounds?.endDate

        for (const day of days) {
          const id = `zam-${shortHash(`${currentCourse.id}-${day}-${start}-${end}-${sStart ?? activeTerm ?? ''}`)}`
          pushDeduplicatedSession({
            id,
            courseId: currentCourse.id,
            day,
            start,
            end,
            location,
            kind: currentKind,
            startDate: sStart,
            endDate: sEnd,
            term: activeTerm
          })
        }
        pendingStart = null
        pendingEnd = null
      } else if (start && end) {
        pendingStart = start
        pendingEnd = end
      }
    } else if (pendingStart && pendingEnd && !skipPlainSchedule) {
      const days = parseDays(line)
      if (days.length > 0) {
        const fbBounds = inferTermBounds(activeTerm)
        const sStart = fbBounds?.startDate
        const sEnd = fbBounds?.endDate
        for (const day of days) {
          const id = `zam-${shortHash(`${currentCourse.id}-${day}-${pendingStart}-${pendingEnd}-${sStart ?? activeTerm ?? ''}`)}`
          pushDeduplicatedSession({
            id,
            courseId: currentCourse.id,
            day,
            start: pendingStart,
            end: pendingEnd,
            kind: currentKind,
            startDate: sStart,
            endDate: sEnd,
            term: activeTerm
          })
        }
        pendingStart = null
        pendingEnd = null
      }
    }
  }

  const courses = [...courseMap.values()]
  let totalCredits = 0
  let gpWeighted = 0
  let gradedCredits = 0
  for (const c of courses) {
    const roles = courseTermRoles.get(c.id)
    const inKnownLms = knownCourses.some((k) => k.id === c.id && k.source === 'lms')
    if (!inKnownLms && roles && roles.has('future') && !roles.has('current')) {
      c.isFutureTerm = true
      c.term = courseFutureLabel.get(c.id) ?? c.term
    } else {
      c.isFutureTerm = false
      c.term = courseCurrentLabel.get(c.id) ?? c.term
    }

    if (!c.isFutureTerm) {
      if (c.credits && c.credits > 0) totalCredits += c.credits
      if (c.officialGrade && LUMS_GRADE_POINTS[c.officialGrade] !== undefined) {
        const cr = c.credits && c.credits > 0 ? c.credits : 3
        gpWeighted += LUMS_GRADE_POINTS[c.officialGrade] * cr
        gradedCredits += cr
      }
    }
  }
  if (termGpa === undefined && gradedCredits > 0) {
    termGpa = Math.round((gpWeighted / gradedCredits) * 100) / 100
  }

  const resolvedTermName = currentTermSeen ?? firstTermSeen
  const summary: ZambeelSummary | undefined =
    termGpa !== undefined || cgpa !== undefined || totalCredits > 0 || resolvedTermName
      ? {
          termName: resolvedTermName,
          termGpa,
          cgpa,
          totalCredits: totalCredits > 0 ? totalCredits : undefined
        }
      : undefined

  // Clear bulk PeopleSoft table upload dates (when >= 2 assessments in a course share the exact same date)
  // so old midterms/quizzes uploaded together in Zambeel never masquerade as newly released grades
  const zamDateCounts = new Map<string, number>()
  for (const g of grades) {
    if (!g.releasedAt) continue
    const key = `${g.courseId}|${g.releasedAt.slice(0, 10)}`
    zamDateCounts.set(key, (zamDateCounts.get(key) ?? 0) + 1)
  }
  for (const g of grades) {
    if (!g.releasedAt) continue
    const key = `${g.courseId}|${g.releasedAt.slice(0, 10)}`
    if ((zamDateCounts.get(key) ?? 0) >= 2) {
      g.releasedAt = ''
    }
  }

  return { courses, sessions, grades, items, events, summary }
}
