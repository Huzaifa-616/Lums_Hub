export interface ParsedGradeRow {
  title: string
  score: number | null
  max: number
  weightPct?: number
  mean?: number
  sd?: number
  median?: number
  statsAjaxUrl?: string
  wicketBaseUrl?: string
  dueMs: number
  notCounted: boolean
}

export interface ParsedGradeCategory {
  name: string
  gradePct?: number
  weightPct?: number
  rows: ParsedGradeRow[]
}

function stripCellHtml(html?: string | null): string {
  if (!html) return ''
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim()
}

function extractWicketAjaxBindings(
  pageHtml: string,
  pageUrl?: string
): { wicketBaseUrl?: string; byComponentId: Map<string, string> } {
  const baseMatch = pageHtml.match(/Wicket\.Ajax\.baseUrl\s*=\s*["']([^"']+)["']/i)
  const wicketBaseUrl = baseMatch?.[1]?.trim() || undefined
  const byComponentId = new Map<string, string>()

  // Sakai inlined portal pages (`/portal/site/<siteId>/page/<pageId>`) embed the Wicket tool servlet
  // whose true base URL is `/portal/site/<siteId>/tool/<placementId>/` (or `<base href="...">`), NOT `/page/`!
  let effectiveBase = pageUrl
  const htmlBaseTag = pageHtml.match(/<base\b[^>]*href=["']([^"']+)["']/i)?.[1]?.trim()
  if (htmlBaseTag) {
    try {
      effectiveBase = pageUrl ? new URL(htmlBaseTag, pageUrl).toString() : htmlBaseTag
    } catch {
      effectiveBase = htmlBaseTag
    }
  } else if (pageUrl && /\/page\//i.test(pageUrl)) {
    const toolPlacementMatch =
      pageHtml.match(/https?:\/\/[^"'\s<>]+\/portal\/(?:site\/[^"'\s<>/]+\/)?tool\/[0-9a-f-]{36}\/(?:gradebook)?/i)?.[0] ??
      pageHtml.match(/\/portal\/(?:site\/[^"'\s<>/]+\/)?tool\/[0-9a-f-]{36}\/(?:gradebook)?/i)?.[0]
    if (toolPlacementMatch) {
      try {
        effectiveBase = new URL(toolPlacementMatch, pageUrl).toString()
      } catch {
        /* keep pageUrl */
      }
    } else {
      const resetMatch = pageHtml.match(/\/portal\/(?:site\/([^"'\s<>/]+)\/)?tool-reset\/([0-9a-f-]{36})/i)
      if (resetMatch?.[2]) {
        const prefix = resetMatch[1] ? `/portal/site/${resetMatch[1]}/tool/${resetMatch[2]}/` : `/portal/tool/${resetMatch[2]}/`
        try {
          effectiveBase = new URL(prefix, pageUrl).toString()
        } catch {
          /* keep pageUrl */
        }
      }
    }
  }

  // If `effectiveBase` ends with `/tool/<uuid>` without a trailing slash, `new URL('./gradebook?...', effectiveBase)`
  // would strip `<uuid>`! Ensure `/tool/<uuid>` always ends with `/` so `./gradebook?...` resolves inside `<uuid>/`.
  if (effectiveBase && /\/tool\/[0-9a-f-]{36}$/i.test(effectiveBase)) {
    effectiveBase = `${effectiveBase}/`
  }

  const callRe = /Wicket\.Ajax\.ajax\(\s*(\{[\s\S]*?\})\s*\)/g
  let m: RegExpExecArray | null
  while ((m = callRe.exec(pageHtml)) !== null) {
    const objStr = m[1]
    const cMatch = objStr.match(/["']?c["']?\s*:\s*["']([^"']+)["']/)
    const uMatch = objStr.match(/["']?u["']?\s*:\s*["']([^"']+)["']/)
    if (!cMatch?.[1] || !uMatch?.[1]) continue
    const rawU = uMatch[1].replace(/\\\//g, '/').replace(/&amp;/g, '&').trim()
    let resolved = rawU
    if (effectiveBase) {
      try {
        resolved = new URL(rawU, effectiveBase).toString()
      } catch {
        resolved = rawU
      }
    }
    byComponentId.set(cMatch[1], resolved)
  }

  return { wicketBaseUrl, byComponentId }
}

/**
 * Layer 1: Sakai GradebookNG `#gradeSummaryTable` semantic class parser.
 */
function parseGradeSummaryTableLayer1(
  tableHtml: string,
  wicket?: { wicketBaseUrl?: string; byComponentId: Map<string, string> }
): ParsedGradeCategory[] {
  const categories: ParsedGradeCategory[] = []
  let currentCat: ParsedGradeCategory = { name: '', rows: [] }

  const tbodies = tableHtml.match(/<tbody[\s\S]*?<\/tbody>/gi) ?? []
  for (const tbody of tbodies) {
    if (/gb-summary-category-row/i.test(tbody)) {
      if (currentCat.rows.length > 0 || currentCat.name) {
        categories.push(currentCat)
      }
      const name = stripCellHtml(tbody.match(/<span[^>]*class=["'][^"']*gb-summary-category-name[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1])
      const gradeRaw = stripCellHtml(tbody.match(/<td[^>]*class=["'][^"']*gb-summary-category-grade[^"']*["'][^>]*>([\s\S]*?)<\/td>/i)?.[1])
      const weightRaw = stripCellHtml(tbody.match(/<td[^>]*class=["'][^"']*gb-summary-category-weight[^"']*["'][^>]*>([\s\S]*?)<\/td>/i)?.[1])
      const gradeNum = parseFloat(gradeRaw.replace(/[^\d.]/g, ''))
      const weightNum = parseFloat(weightRaw.replace(/[^\d.]/g, ''))
      currentCat = {
        name,
        gradePct: Number.isNaN(gradeNum) ? undefined : gradeNum,
        weightPct: Number.isNaN(weightNum) ? undefined : weightNum,
        rows: []
      }
      continue
    }

    const rowMatches = tbody.match(/<tr[^>]*class=["'][^"']*gb-summary-grade-row[\s\S]*?<\/tr>/gi) ?? []
    for (const tr of rowMatches) {
      const title = stripCellHtml(
        tr.match(/<(?:span|div|a|td)[^>]*class=["'][^"']*gb-summary-grade-title[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div|a|td)>/i)?.[1]
      )
      if (!title) continue
      const rawScoreStr = stripCellHtml(tr.match(/<span[^>]*class=["'][^"']*gb-summary-grade-score-raw[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1])
      const outOfStr = stripCellHtml(tr.match(/<span[^>]*class=["'][^"']*gb-summary-grade-score-outof[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1])
      const weightCell = stripCellHtml(tr.match(/<td[^>]*class=["'][^"']*gb-summary-grade-weight[^"']*["'][^>]*>([\s\S]*?)<\/td>/i)?.[1])
      const dueKeyMatch = tr.match(/<td[^>]*class=["'][^"']*gb-summary-grade-duedate[^"']*["'][^>]*data-sort-key=["'](\d+)["']/i)
      const dueMs = dueKeyMatch ? Number(dueKeyMatch[1]) : 0
      const notCounted = /gb-flag-not-counted|not counted toward course grade/i.test(tr)

      const hasDigits = /\d/.test(rawScoreStr)
      const scoreNum = hasDigits ? parseFloat(rawScoreStr.replace(/[^\d.]/g, '')) : NaN
      const maxNum = parseFloat(outOfStr.replace(/[^\d.]/g, ''))
      const rowWeightNum = parseFloat(weightCell.replace(/[^\d.]/g, ''))

      // Extract inline / data-attribute statistics if Sakai GradebookNG exposes class stats on the row
      const meanAttr = tr.match(/(?:data-mean|mean\s*[:=])\s*["']?(\d+(?:\.\d+)?)/i)
      const sdAttr = tr.match(/(?:data-stddev|data-sd|(?:std\.?\s*dev|sd)\s*[:=])\s*["']?(\d+(?:\.\d+)?)/i)
      const medAttr = tr.match(/(?:data-median|median\s*[:=])\s*["']?(\d+(?:\.\d+)?)/i)
      const meanVal = meanAttr ? parseFloat(meanAttr[1]) : NaN
      const sdVal = sdAttr ? parseFloat(sdAttr[1]) : NaN
      const medVal = medAttr ? parseFloat(medAttr[1]) : NaN

      // Extract Wicket AJAX URL for the GradebookNG statistics bar-chart icon (`a.gb-summary-grade-stats`)
      let statsAjaxUrl: string | undefined
      if (wicket && wicket.byComponentId.size > 0) {
        const statsAnchor =
          tr.match(/<a\b[^>]*class=["'][^"']*gb-summary-grade-stats[^"']*["'][^>]*>/i)?.[0] ??
          tr.match(/<a\b[^>]*id=["'][^"']*assignmentStatsLink[^"']*["'][^>]*>/i)?.[0]
        const statsId =
          statsAnchor?.match(/\bid=["']([^"']+)["']/i)?.[1] ??
          tr.match(/\bid=["'](assignmentStatsLink[^"']*)["']/i)?.[1]
        if (statsId) {
          statsAjaxUrl = wicket.byComponentId.get(statsId)
        }
      }

      currentCat.rows.push({
        title,
        score: Number.isNaN(scoreNum) ? null : scoreNum,
        max: Number.isNaN(maxNum) || maxNum <= 0 ? 100 : maxNum,
        weightPct: Number.isNaN(rowWeightNum) || rowWeightNum <= 0 ? undefined : rowWeightNum,
        mean: !Number.isNaN(meanVal) ? meanVal : undefined,
        sd: !Number.isNaN(sdVal) && sdVal > 0 ? sdVal : undefined,
        median: !Number.isNaN(medVal) ? medVal : undefined,
        statsAjaxUrl,
        wicketBaseUrl: statsAjaxUrl ? wicket?.wicketBaseUrl : undefined,
        dueMs: isFinite(dueMs) ? dueMs : 0,
        notCounted
      })
    }
  }

  if (currentCat.rows.length > 0 || currentCat.name) {
    categories.push(currentCat)
  }
  return categories
}

/**
 * Layer 2: Generic column-header table fallback — survives future Sakai / portal redesigns
 * even if `#gradeSummaryTable` and every `gb-summary-*` CSS class is renamed or removed.
 */
function parseGenericGradeTablesLayer2(pageHtml: string): ParsedGradeCategory[] {
  const tables = pageHtml.match(/<table[\s\S]*?<\/table>/gi) ?? []
  const rowsOut: ParsedGradeRow[] = []

  for (const tbl of tables) {
    const trs = tbl.match(/<tr[\s\S]*?<\/tr>/gi) ?? []
    if (trs.length < 2) continue

    const extractCells = (tr: string): string[] =>
      (tr.match(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi) ?? []).map((c) => stripCellHtml(c))

    let headerIdx = -1
    let titleCol = -1
    let gradeCol = -1
    let maxCol = -1
    let weightCol = -1
    let dueCol = -1

    for (let i = 0; i < Math.min(trs.length, 3); i++) {
      const headers = extractCells(trs[i]).map((h) => h.toLowerCase())
      const tc = headers.findIndex((h) => /\b(gradebook\s*item|grade\s*item|item|title|assessment|assignment)\b/.test(h))
      const gc = headers.findIndex((h, idx) => idx !== tc && /\b(grade|score|points|mark|marks)\b/.test(h))
      if (tc >= 0 && gc >= 0) {
        headerIdx = i
        titleCol = tc
        gradeCol = gc
        maxCol = headers.findIndex((h, idx) => idx !== gc && /\b(out\s+of|max|total\s+points|possible)\b/.test(h))
        weightCol = headers.findIndex((h, idx) => idx !== gc && /\b(weight|%)\b/.test(h))
        dueCol = headers.findIndex((h) => /\b(due|date)\b/.test(h))
        break
      }
    }

    if (headerIdx < 0) continue

    for (let r = headerIdx + 1; r < trs.length; r++) {
      const rawTr = trs[r]
      const cells = extractCells(rawTr)
      if (cells.length <= Math.max(titleCol, gradeCol)) continue

      const title = cells[titleCol]?.trim() ?? ''
      if (!title || /\b(course\s+grade|category\s+average|total\s+points|overall)\b/i.test(title)) continue

      const gradeText = cells[gradeCol]?.trim() ?? ''
      let score: number | null = null
      let max = 100

      // Match "18.5 / 20" or "18.5 out of 20"
      const slashMatch = gradeText.match(/(\d+(?:\.\d+)?)\s*(?:\/|out\s+of)\s*(\d+(?:\.\d+)?)/i)
      if (slashMatch) {
        score = parseFloat(slashMatch[1])
        max = parseFloat(slashMatch[2]) || 100
      } else {
        const pctMatch = gradeText.match(/(\d+(?:\.\d+)?)\s*%/)
        if (pctMatch) {
          score = parseFloat(pctMatch[1])
          max = 100
        } else if (/\d/.test(gradeText) && !/^[-–—]$/.test(gradeText)) {
          const n = parseFloat(gradeText.replace(/[^\d.]/g, ''))
          if (!Number.isNaN(n)) score = n
          if (maxCol >= 0 && cells[maxCol]) {
            const mn = parseFloat(cells[maxCol].replace(/[^\d.]/g, ''))
            if (!Number.isNaN(mn) && mn > 0) max = mn
          }
        }
      }

      let weightPct: number | undefined
      if (weightCol >= 0 && cells[weightCol]) {
        const wn = parseFloat(cells[weightCol].replace(/[^\d.]/g, ''))
        if (!Number.isNaN(wn) && wn > 0) weightPct = wn
      }

      let dueMs = 0
      const sortKey = rawTr.match(/data-sort-key=["'](\d{10,14})["']/i)
      if (sortKey) {
        dueMs = Number(sortKey[1])
      } else if (dueCol >= 0 && cells[dueCol]) {
        const parsedDue = Date.parse(cells[dueCol])
        if (!Number.isNaN(parsedDue) && parsedDue > 0) dueMs = parsedDue
      }

      const notCounted = /not\s+counted|will\s+not\s+be\s+counted/i.test(`${rawTr} ${title}`)
      rowsOut.push({ title, score, max, weightPct, dueMs, notCounted })
    }
  }

  return rowsOut.length > 0 ? [{ name: 'Grades', rows: rowsOut }] : []
}

/**
 * Multi-layer resilient Gradebook HTML parser shared by Desktop and Android.
 */
export function parseResilientGradebookHtml(pageHtml: string, pageUrl?: string): ParsedGradeCategory[] {
  const tableMatch = pageHtml.match(/<table[^>]*id=["']gradeSummaryTable["'][\s\S]*?<\/table>/i)
  if (tableMatch) {
    const wicket = extractWicketAjaxBindings(pageHtml, pageUrl)
    const layer1 = parseGradeSummaryTableLayer1(tableMatch[0], wicket)
    if (layer1.some((c) => c.rows.length > 0)) return layer1
  }
  return parseGenericGradeTablesLayer2(pageHtml)
}
