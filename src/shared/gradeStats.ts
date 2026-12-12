import type { Announcement, Email, Grade, GradeStatOverride, PiazzaPost, SlackMessage } from './types'

export interface ExtractedStat {
  courseId?: string
  targetHint: string // e.g. "midterm 1", "quiz 2", "exam 1", "assignment 3"
  mean?: number
  sd?: number
  median?: number
  max?: number
}

export interface ParsedGradebookChartStats {
  classAverage?: number
  stdDev?: number
  median?: number
  statsFromChart: boolean
  totalGraded: number
  topPercent?: number
  strictlyAboveCount?: number
  sameBracketCount?: number
  bracketLabel?: string
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * Parses the Wicket `<ajax-response>` XML returned when clicking Sakai GradebookNG's
 * `assignmentStatsLink` bar-chart icon (`StudentAssignmentStatisticsPanel` -> `AssignmentGradeChart`).
 *
 * Extracts `renderChart('{"dataset":{"0-50":26,"50-60":19,...},"studentGradeRange":"90-100"}')`
 * and computes:
 * - Total students graded
 * - Exact student counts in & strictly above the student's bracket
 * - Tied-midpoint Top % rank (`topPercent`, e.g. 12 => Top 12%)
 * - Grouped-bin Mean, SD, and Median scaled to `max`
 */
export function parseGradebookStatsAjax(
  rawXml: string,
  score: number | null,
  max: number
): ParsedGradebookChartStats | null {
  if (!rawXml || max <= 0) return null

  const unescaped = rawXml
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

  const callMatch =
    unescaped.match(/renderChart(?:Data)?\(\s*'(\{[\s\S]*?\})'\s*\)/i) ??
    unescaped.match(/renderChart(?:Data)?\(\s*"(\{[\s\S]*?\})"\s*\)/i)
  if (!callMatch?.[1]) return null

  let chartObj: { dataset?: Record<string, number>; studentGradeRange?: string } | null = null
  try {
    const cleanedJson = callMatch[1].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\//g, '/')
    chartObj = JSON.parse(cleanedJson)
  } catch {
    try {
      chartObj = JSON.parse(callMatch[1])
    } catch {
      return null
    }
  }

  if (!chartObj?.dataset || typeof chartObj.dataset !== 'object') return null

  interface Bin {
    label: string
    low: number
    high: number
    mid: number
    count: number
  }

  const bins: Bin[] = []
  for (const [rawLabel, rawCount] of Object.entries(chartObj.dataset)) {
    const label = String(rawLabel).trim()
    const count = Math.max(0, Math.round(Number(rawCount) || 0))
    const rangeMatch = label.match(/(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)/)
    if (rangeMatch) {
      const low = parseFloat(rangeMatch[1])
      const high = parseFloat(rangeMatch[2])
      if (!Number.isNaN(low) && !Number.isNaN(high) && high > low) {
        // For Sakai's wide 0-50% bin, 32.5% avoids over-dragging the mean toward 0%
        const mid = low === 0 && high === 50 ? 32.5 : (low + high) / 2
        bins.push({ label, low, high, mid, count })
      }
    } else if (/extra|>\s*100|100\s*\+/i.test(label)) {
      bins.push({ label, low: 100, high: 110, mid: 102, count })
    }
  }

  if (bins.length === 0) return null
  bins.sort((a, b) => a.low - b.low)

  const totalGraded = bins.reduce((acc, b) => acc + b.count, 0)
  if (totalGraded <= 0) return null

  // Grouped-frequency Mean, SD, and interpolated Median (in %, then scaled to `max`)
  const meanPct = bins.reduce((acc, b) => acc + b.count * b.mid, 0) / totalGraded
  const variancePct = bins.reduce((acc, b) => acc + b.count * (b.mid - meanPct) ** 2, 0) / totalGraded
  const sdPct = Math.sqrt(Math.max(0, variancePct))

  let medianPct = meanPct
  const half = totalGraded / 2
  let cum = 0
  for (const b of bins) {
    if (cum + b.count >= half && b.count > 0) {
      const frac = (half - cum) / b.count
      medianPct = b.low + frac * (b.high - b.low)
      break
    }
    cum += b.count
  }

  const scale = max / 100
  const classAverage = round2(meanPct * scale)
  const stdDev = sdPct > 0 ? round2(sdPct * scale) : undefined
  const median = round2(medianPct * scale)

  // Locate student's own percentage bracket
  let myBin: Bin | undefined
  const rangeHint = chartObj.studentGradeRange?.trim()
  if (rangeHint) {
    myBin = bins.find((b) => b.label === rangeHint)
  }
  if (!myBin && score !== null && max > 0) {
    const pct = (score / max) * 100
    if (pct > 100) {
      myBin = bins.find((b) => b.low >= 100) ?? bins[bins.length - 1]
    } else {
      // Match Sakai's `determineKeyForGrade` bucket boundaries
      myBin =
        bins.find((b, idx) => (idx === bins.length - 1 ? pct >= b.low && pct <= b.high : pct >= b.low && pct < b.high)) ??
        bins[bins.length - 1]
    }
  }

  let topPercent: number | undefined
  let strictlyAboveCount: number | undefined
  let sameBracketCount: number | undefined
  let bracketLabel: string | undefined

  if (myBin) {
    bracketLabel = myBin.label
    sameBracketCount = myBin.count
    strictlyAboveCount = bins.filter((b) => b.low >= myBin!.high).reduce((acc, b) => acc + b.count, 0)
    // Standard tied-bracket midpoint rank from top: (strictlyAbove + 0.5 * sameBracket) / N
    const rankFromTop = ((strictlyAboveCount + 0.5 * sameBracketCount) / totalGraded) * 100
    topPercent = Math.max(1, Math.min(99, Math.round(rankFromTop)))
  }

  return {
    classAverage,
    stdDev,
    median,
    statsFromChart: true,
    totalGraded,
    topPercent,
    strictlyAboveCount,
    sameBracketCount,
    bracketLabel
  }
}

function normTokens(s: string): string {
  return s
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[-_()/.,:]/g, ' ')
    .replace(/\bsuprise\b/g, 'surprise')
    .replace(/\bmid\s+term\b/g, 'midterm')
    .replace(/\bhw\b/g, 'homework')
    .replace(/\ba(\d+)\b/g, 'assignment $1')
    .replace(/\bq(\d+)\b/g, 'quiz $1')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Natural progression offset (in ms, 0 .. ~36 hours) so bulk/undated grades in a course
 * order chronologically (`Lab 12` > `Lab 11` > `Lab 1`, `Quiz 6` > `Quiz 1`, `Midterm 2` > `Midterm 1`).
 */
export function assessmentSeqOffsetMs(title: string): number {
  const rawLower = title.toLowerCase()
  const weekMatch = rawLower.match(/\bweek\s*(\d{1,2})(?:\s*[/&-]\s*(\d{1,2}))?\b/)
  const explicitWeek = weekMatch ? parseInt(weekMatch[2] || weekMatch[1], 10) : null

  const t = normTokens(title)
  if (/\battend[ae]nce\b/.test(t)) return 0

  const numMatch =
    t.match(/\b(?:surprise quiz|midterm|exam|quiz|assignment|homework|pset|lab|project|part)\s+(\d{1,2})\b/) ??
    t.match(/\b(\d{1,2})\b/)
  const seq = numMatch ? Math.min(20, parseInt(numMatch[1], 10)) : null

  let approxWeek = explicitWeek ?? 6
  if (explicitWeek === null) {
    if (/\bfinal\b/.test(t)) approxWeek = 15
    else if (/\b(midterm|exam)\b/.test(t)) approxWeek = seq === 2 ? 11.5 : seq && seq >= 3 ? 13.5 : 7.5
    else if (/\bproject\b/.test(t)) approxWeek = seq ? 9 + seq * 1.5 : 12.5
    else if (/\blab\b/.test(t)) approxWeek = seq ?? 6
    else if (/\bsurprise quiz\b/.test(t)) approxWeek = seq ? seq * 1.65 : 8
    else if (/\bquiz\b/.test(t)) approxWeek = seq ? seq * 2.0 : 8
    else if (/\b(assignment|homework|pset|problem set)\b/.test(t)) approxWeek = seq ? seq * 2.3 : 8
  }

  return Math.round(Math.max(1, Math.min(16, approxWeek)) * 3600_000)
}

/**
 * Computes a student's relative Z-score: (score - mean) / sd.
 * Returns null if score, mean, or sd (<= 0) is unavailable.
 */
export function computeZScore(score: number | null, mean?: number, sd?: number): number | null {
  if (score === null || mean === undefined || sd === undefined || sd <= 0) return null
  const z = (score - mean) / sd
  if (!Number.isFinite(z) || Math.abs(z) > 6) return null
  return Math.round(z * 100) / 100
}

/**
 * Computes weighted (or unweighted) average Z-score across all assessments in a course that have Mean + SD.
 */
export function courseRelativeZ(grades: Grade[]): { z: number | null; count: number } {
  let wSum = 0
  let wTotal = 0
  let plainSum = 0
  let count = 0
  for (const g of grades) {
    if (g.letterGrade) continue
    const z = computeZScore(g.score, g.classAverage, g.stdDev)
    if (z === null) continue
    count++
    plainSum += z
    if (g.weight && g.weight > 0) {
      wSum += z * g.weight
      wTotal += g.weight
    }
  }
  if (count === 0) return { z: null, count: 0 }
  const avg = wTotal > 0 ? wSum / wTotal : plainSum / count
  return { z: Math.round(avg * 100) / 100, count }
}

/**
 * Scans course Announcements, Piazza posts, Slack messages, and Emails for instructor-posted
 * class statistics such as:
 *   "Midterm 1 stats: Mean = 52.4, SD = 14.8, Median = 54"
 *   "Quiz 2 average was 14.5 with a standard deviation of 3.2"
 * and merges them (plus any manual `userOverrides`) onto matching `Grade` entries!
 */
export function enrichGradesWithStats(
  grades: Grade[],
  sources: {
    announcements: Announcement[]
    piazza: PiazzaPost[]
    slack: SlackMessage[]
    emails: Email[]
  },
  userOverrides?: Record<string, GradeStatOverride>
): Grade[] {
  const discovered: ExtractedStat[] = []
  const releaseHints: { courseId: string; targetHint: string; postedMs: number }[] = []
  const nowMs = Date.now()

  const scanReleaseDate = (courseId: string | undefined, subject: string, body: string, postedAt?: string) => {
    if (!courseId || !postedAt) return
    const postedMs = Date.parse(postedAt)
    if (!Number.isFinite(postedMs) || postedMs <= 0 || postedMs > nowMs + 5 * 60_000) return
    const head = `${subject}\n${body.slice(0, 500)}`
    if (
      !/\b((?:grades?|marks?|scores?|results?)\s+(?:for\s+[\w\s]+\s+)?(?:are|have\s+been|is)?\s*(?:now\s+)?(?:out|posted|uploaded|released|published|available)|(?:posted|uploaded|released|published)\s+(?:the\s+)?(?:grades?|marks?|scores?))\b/i.test(
        head
      )
    ) {
      return
    }
    const re = /\b((?:surprise\s+quiz|suprise\s+quiz|mid\s*-?term|final|exam|quiz|assignment|pset|problem\s+set|homework|hw|lab|project)\s*\d*)\b/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(head)) !== null) {
      const hint = normTokens(m[1])
      if (hint.length >= 3) {
        releaseHints.push({ courseId, targetHint: hint, postedMs })
      }
    }
  }

  const scanText = (courseId: string | undefined, subject: string, body: string) => {
    const full = `${subject}\n${body}`
    if (!/\b(mean|average|avg|std\.?\s*dev|standard\s+deviation|\bsd\b|median)\b/i.test(full)) return

    // Look for mean / average
    const meanMatch =
      full.match(/\b(?:class\s+)?(?:mean|average|avg)\s*(?:score|marks?)?\s*(?:is|was|=|:|-)?\s*(\d{1,3}(?:\.\d{1,2})?)\b/i) ||
      full.match(/\b(\d{1,3}(?:\.\d{1,2})?)\s*\(\s*mean\s*\)/i)

    const sdMatch =
      full.match(/\b(?:std\.?\s*dev(?:iation)?|standard\s+deviation|\bsd\b|\bsigma\b)\s*(?:is|was|=|:|-)?\s*(\d{1,3}(?:\.\d{1,2})?)\b/i)

    const medianMatch =
      full.match(/\bmedian\s*(?:score|marks?)?\s*(?:is|was|=|:|-)?\s*(\d{1,3}(?:\.\d{1,2})?)\b/i)

    if (!meanMatch && !medianMatch) return

    const targetMatch = full.match(
      /\b((?:mid\s*-?term|final|exam|quiz|assignment|pset|problem\s+set|homework|hw|lab|project)\s*\d*)\b/i
    )
    if (!targetMatch) return

    const mean = meanMatch ? parseFloat(meanMatch[1]) : undefined
    const sd = sdMatch ? parseFloat(sdMatch[1]) : undefined
    const median = medianMatch ? parseFloat(medianMatch[1]) : undefined

    if ((mean !== undefined && !Number.isNaN(mean)) || (median !== undefined && !Number.isNaN(median))) {
      discovered.push({
        courseId,
        targetHint: normTokens(targetMatch[1]),
        mean: mean !== undefined && !Number.isNaN(mean) ? mean : undefined,
        sd: sd !== undefined && !Number.isNaN(sd) && sd > 0 ? sd : undefined,
        median: median !== undefined && !Number.isNaN(median) ? median : undefined
      })
    }
  }

  for (const a of sources.announcements) {
    scanText(a.courseId, a.title, a.body)
    scanReleaseDate(a.courseId, a.title, a.body, a.postedAt)
  }
  for (const p of sources.piazza) {
    const body = `${p.snippet}\n${p.body ?? ''}`
    scanText(p.courseId, p.subject, body)
    if (p.instructor) scanReleaseDate(p.courseId, p.subject, body, p.postedAt)
  }
  for (const s of sources.slack) {
    scanText(s.courseId, '', s.text)
  }
  for (const e of sources.emails) {
    if (e.courseId) {
      const body = `${e.preview}\n${e.body ?? ''}`
      scanText(e.courseId, e.subject, body)
    }
  }

  // Detect bulk-stamped clusters (e.g. Zambeel course rows sharing one upload date, or initial undated LMS gradebook sync)
  const bucketCounts = new Map<string, number>()
  for (const g of grades) {
    if (g.letterGrade) continue
    const ms = Date.parse(g.releasedAt)
    if (!Number.isFinite(ms)) continue
    const bKey =
      g.source === 'zambeel'
        ? `zam|${g.courseId}|${g.releasedAt.slice(0, 10)}`
        : `lms|${g.courseId}|${Math.floor(ms / 15_000)}`
    bucketCounts.set(bKey, (bucketCounts.get(bKey) ?? 0) + 1)
  }

  const findCommReleaseMs = (g: Grade): number | null => {
    const gNorm = normTokens(g.title)
    if (!gNorm) return null
    const gNum = gNorm.match(/\b(\d{1,2})\b/)?.[1]
    let best: number | null = null
    for (const h of releaseHints) {
      if (h.courseId !== g.courseId) continue
      const hNum = h.targetHint.match(/\b(\d{1,2})\b/)?.[1]
      if ((gNum || hNum) && gNum !== hNum) continue
      if (gNorm === h.targetHint || gNorm.startsWith(h.targetHint + ' ') || h.targetHint.startsWith(gNorm + ' ') || gNorm.includes(h.targetHint)) {
        if (best === null || h.postedMs < best) best = h.postedMs
      }
    }
    return best
  }

  return grades.map((g) => {
    let mean = g.classAverage
    let sd = g.stdDev
    let median = g.median
    let fromChart = g.statsFromChart

    // 1) Auto-matched exact stats from course communications (overrides chart-estimated Mean/SD, keeps exact chart counts/Top%)
    if (!g.letterGrade && (mean === undefined || sd === undefined || fromChart)) {
      const gNorm = normTokens(g.title)
      const hit = discovered.find((d) => {
        if (d.courseId && d.courseId !== g.courseId) return false
        if (!d.courseId) return false
        return gNorm.includes(d.targetHint) || d.targetHint.includes(gNorm)
      })
      if (hit) {
        if ((mean === undefined || fromChart) && hit.mean !== undefined && hit.mean <= g.max * 1.05) {
          mean = hit.mean
          fromChart = false
        }
        if ((sd === undefined || g.statsFromChart) && hit.sd !== undefined && hit.sd <= g.max) {
          sd = hit.sd
          fromChart = false
        }
        if ((median === undefined || g.statsFromChart) && hit.median !== undefined && hit.median <= g.max * 1.05) {
          median = hit.median
        }
      }
    }

    // 2) Explicit user override always wins
    const ov = userOverrides?.[g.id]
    if (ov) {
      if (ov.mean !== undefined) {
        mean = ov.mean
        fromChart = false
      }
      if (ov.sd !== undefined) {
        sd = ov.sd
        fromChart = false
      }
      if (ov.median !== undefined) median = ov.median
    }

    // 3) Repair bulk-stamped timestamps & upgrade due-date timestamps when an actual grade-release announcement/post exists
    let releasedAt = g.releasedAt
    if (!g.letterGrade) {
      const curMs = Date.parse(g.releasedAt)
      const bKey =
        Number.isFinite(curMs)
          ? g.source === 'zambeel'
            ? `zam|${g.courseId}|${g.releasedAt.slice(0, 10)}`
            : `lms|${g.courseId}|${Math.floor(curMs / 15_000)}`
          : ''
      const bCount = bKey ? (bucketCounts.get(bKey) ?? 0) : 0
      const isBulkCluster = (g.source === 'zambeel' && bCount >= 2) || (g.source === 'lms' && bCount >= 4)
      const commMs = g.source === 'lms' ? findCommReleaseMs(g) : null

      if (isBulkCluster) {
        if (commMs !== null) {
          releasedAt = new Date(commMs).toISOString()
        } else {
          const baseBackDays = g.source === 'zambeel' ? 30 : 12
          const rebasedMs = Math.min(nowMs - 60_000, nowMs - baseBackDays * 86400_000 + assessmentSeqOffsetMs(g.title))
          releasedAt = new Date(rebasedMs).toISOString()
        }
      } else if (commMs !== null && (!Number.isFinite(curMs) || commMs > curMs)) {
        // Gradebook rows often only store the quiz/assignment due date; the grade-release announcement is when marks actually came out!
        releasedAt = new Date(commMs).toISOString()
      }
    }

    if (
      mean === g.classAverage &&
      sd === g.stdDev &&
      median === g.median &&
      fromChart === g.statsFromChart &&
      releasedAt === g.releasedAt
    ) {
      return g
    }
    return {
      ...g,
      releasedAt,
      classAverage: mean,
      stdDev: sd,
      median,
      statsFromChart: fromChart
    }
  })
}
