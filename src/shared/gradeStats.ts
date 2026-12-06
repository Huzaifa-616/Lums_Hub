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
    .replace(/[-_()/.,:]/g, ' ')
    .replace(/\bmid\s+term\b/g, 'midterm')
    .replace(/\bhw\b/g, 'homework')
    .replace(/\ba(\d+)\b/g, 'assignment $1')
    .replace(/\bq(\d+)\b/g, 'quiz $1')
    .replace(/\s+/g, ' ')
    .trim()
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

  for (const a of sources.announcements) scanText(a.courseId, a.title, a.body)
  for (const p of sources.piazza) scanText(p.courseId, p.subject, `${p.snippet}\n${p.body ?? ''}`)
  for (const s of sources.slack) scanText(s.courseId, '', s.text)
  for (const e of sources.emails) {
    if (e.courseId) scanText(e.courseId, e.subject, `${e.preview}\n${e.body ?? ''}`)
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

    if (mean === g.classAverage && sd === g.stdDev && median === g.median && fromChart === g.statsFromChart) return g
    return {
      ...g,
      classAverage: mean,
      stdDev: sd,
      median,
      statsFromChart: fromChart
    }
  })
}
