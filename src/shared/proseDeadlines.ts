import type { DeadlineItem, InboxLink, ItemType, SourceData, SourceId } from './types'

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

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6
}

interface CandidateDoc {
  uid: string
  source: SourceId
  viaLabel: string
  courseId?: string
  title: string
  body: string
  links?: InboxLink[]
  postedAt: string
  url?: string
}

/**
 * Converts rich Sakai / email / post HTML into clean multi-paragraph text (up to 25,000 chars,
 * zero mid-sentence truncation) while extracting all `<a href>` hyperlinks, bare URLs, and
 * Sakai attachment objects (`{ name, url }`) as 1-tap `InboxLink`s.
 */
export function formatRichContent(
  rawHtmlOrText?: string | null,
  attachments?: unknown[] | null,
  baseOrigin = 'https://lms.lums.edu.pk'
): { text: string; links: InboxLink[] } {
  const seenUrls = new Set<string>()
  const links: InboxLink[] = []

  const resolveUrl = (u: string): string | null => {
    let clean = String(u || '')
      .replace(/&amp;/g, '&')
      .replace(/[),.;:]+$/, '')
      .trim()
    if (!clean) return null
    if (clean.startsWith('/')) clean = `${baseOrigin.replace(/\/$/, '')}${clean}`
    try {
      const parsed = new URL(clean)
      if (parsed.hostname.includes('safelinks.protection.outlook.com')) {
        const inner = parsed.searchParams.get('url')
        if (inner && /^https?:\/\//i.test(inner)) clean = inner
      }
    } catch {
      /* ignore */
    }
    if (!/^https?:\/\//i.test(clean)) return null
    if (/^(https?:\/\/schemas\.|https?:\/\/www\.w3\.org)/i.test(clean)) return null
    return clean
  }

  const addLink = (rawUrl: string, rawLabel?: string) => {
    const cleanUrl = resolveUrl(rawUrl)
    if (!cleanUrl || seenUrls.has(cleanUrl)) return
    seenUrls.add(cleanUrl)
    let lbl = String(rawLabel || '')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim()
    if (!lbl || lbl.length > 76 || /^https?:\/\//i.test(lbl)) {
      try {
        const u = new URL(cleanUrl)
        const fileSeg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '')
        if (fileSeg && /\.(pdf|docx?|pptx?|xlsx?|zip|py|cpp|txt|csv)$/i.test(fileSeg)) {
          lbl = fileSeg.slice(0, 68)
        } else {
          lbl = u.hostname.replace(/^www\./, '') + (u.pathname && u.pathname !== '/' ? u.pathname.slice(0, 30) : '')
        }
      } catch {
        lbl = cleanUrl.slice(0, 50)
      }
    }
    links.push({ label: lbl, url: cleanUrl })
  }

  let working = String(rawHtmlOrText || '')
  if (working) {
    working = working.replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, '')

    // Extract <a href="...">label</a> and inline generic anchor labels ("click here", "form", etc.)
    working = working.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
      const resolved = resolveUrl(href)
      const innerText = String(inner || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      if (resolved) addLink(resolved, innerText)
      if (!resolved) return innerText
      if (!innerText) return resolved
      if (/^https?:\/\//i.test(innerText)) return resolved
      if (/^(here|click\s*here|link|this\s*link|form|this\s*form|google\s*form|submit\s*here)$/i.test(innerText)) {
        return `${innerText} (${resolved})`
      }
      return innerText
    })

    working = working
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|h\d|ul|ol|blockquote|section)>/gi, '\n\n')
      .replace(/<\/li>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&ndash;/gi, '–')
      .replace(/&mdash;/gi, '—')
      .replace(/&rsquo;|&lsquo;|&#39;/gi, "'")
      .replace(/&ldquo;|&rdquo;|&quot;/gi, '"')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
      .replace(/\u00A0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()

    // Extract any bare URLs present in the text
    for (const m of working.matchAll(/https?:\/\/[^\s<>"')]+/gi)) {
      addLink(m[0])
    }
  }

  // Extract Sakai / API attachment objects (`attachments: [{ name, url }]`)
  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att || typeof att !== 'object') continue
      const o = att as Record<string, unknown>
      const rawUrl = String(o.url ?? o.ref ?? o.href ?? '').trim()
      if (!rawUrl) continue
      const rawName = String(o.name ?? o.title ?? o.filename ?? '').trim()
      addLink(rawUrl, rawName ? `Attachment · ${rawName}` : undefined)
    }
  }

  return {
    text: working.slice(0, 25_000),
    links: links.slice(0, 25)
  }
}

const NOISE_TITLE_RE =
  /\b(contestation|re-?check|re-?grade|marks?\s+(?:uploaded|are\s+up|released|posted)|grades?\s+(?:uploaded|released|posted)|attendance\s+uploaded|recording\s+link|office\s+hours?|grand\s+tutorial|online\s+session\s+link)\b/i

const NOISE_SENTENCE_RE =
  /\b(contestation|will\s+be\s+released|has\s+been\s+marked|marks\s+for|grades\s+are\s+up|office\s+hours|no\s+(?:form\s+)?submission)\b/i

const TRIGGER_RE =
  /\b(due(?:\s+on|\s+by|\s+date)?|deadline|submit(?:ted)?\s+(?:by|before|on|until|latest\s+by)|submission\s+(?:by|on|deadline|closes)|fill\s+(?:in|out)[^.\n]{0,75}?\bby|form\s+by|will\s+be\s+held\s+on|scheduled\s+(?:for|on)|takes?\s+place\s+on|(?:quiz|exam|mid\s*-?term|test)\s*(?:#?\d+)?\s+is\s+on|extended\s+(?:to|until|till))\b/i

function shortHash(s: string): string {
  let h = 5381
  for (const ch of s) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0
  return h.toString(36)
}

function normAssessmentKey(title: string): string {
  const s = title.toLowerCase()
  const pset = s.match(/\b(?:pset|problem\s*set)\s*#?0*(\d+)\b/)
  if (pset) return `pset:${pset[1]}`
  const hw = s.match(/\b(?:assignment|hw|homework)\s*#?0*(\d+)\b/)
  if (hw) return `assign:${hw[1]}`
  const quiz = s.match(/\bquiz\s*#?0*(\d+)\b/)
  if (quiz) return `quiz:${quiz[1]}`
  const lab = s.match(/\blab\s*#?0*(\d+)\b/)
  if (lab) return `lab:${lab[1]}`
  const mid = s.match(/\bmid\s*-?\s*term\s*#?0*(\d*)\b/)
  if (mid) return `midterm:${mid[1] || '1'}`
  if (/\bfinal\s+exam/i.test(s)) return 'final:1'
  return s.replace(/[^a-z0-9]+/g, '').slice(0, 28)
}

function extractAssessmentTitle(docTitle: string, sentence: string): { title: string; type: ItemType } | null {
  const sources = [docTitle, sentence]
  for (const src of sources) {
    const pset = src.match(/\b(?:PSET|Problem\s+Set)\s*#?\s*(\d+)\b/i)
    if (pset) return { title: `PSET ${pset[1]}`, type: 'assignment' }

    const assign = src.match(/\b(Assignment|Homework|HW)\s*#?\s*(\d+)\b/i)
    if (assign) {
      const prefix = /^hw$/i.test(assign[1]) ? 'HW' : assign[1][0].toUpperCase() + assign[1].slice(1).toLowerCase()
      return { title: `${prefix} ${assign[2]}`, type: 'assignment' }
    }

    const quiz = src.match(/\b((?:Announced\s+|Self-Reflection\s+)?Quiz\s*#?\s*\d+)\b/i)
    if (quiz) {
      const clean = quiz[1].replace(/^Announced\s+/i, '').replace(/\s+/g, ' ').trim()
      return { title: clean[0].toUpperCase() + clean.slice(1), type: 'quiz' }
    }

    const mid = src.match(/\b(Mid\s*-?\s*term(?:\s+\d+)?|Final\s+Exam(?:ination)?)\b/i)
    if (mid) return { title: mid[1].replace(/\s+/g, ' ').trim(), type: 'exam' }

    const lab = src.match(/\b(Lab(?:\s+Assignment|\s+Report)?\s*#?\s*\d+)\b/i)
    if (lab) return { title: lab[1].replace(/\s+/g, ' ').trim(), type: 'lab' }

    const proj = src.match(/\b(Project\s+(?:Proposal|Report|Milestone\s*\d*|Submission|Presentation)|Research\s+Proposal)\b/i)
    if (proj) return { title: proj[1].replace(/\s+/g, ' ').trim(), type: 'project' }
  }
  return null
}

function parseTimeInSentence(sentence: string, defaultHour: number, defaultMin: number): { h: number; m: number } {
  if (/\bmidnight\b/i.test(sentence)) return { h: 23, m: 59 }
  if (/\bnoon\b/i.test(sentence)) return { h: 12, m: 0 }

  // Match e.g. "at 3:30 PM", "by 11:59pm", "at 6.30 PM", "by 5 pm", "at 18:00"
  const ampm = sentence.match(/\b(?:at|by|before|till|until)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i)
  if (ampm) {
    let h = parseInt(ampm[1], 10)
    const m = ampm[2] ? parseInt(ampm[2], 10) : 0
    const mer = ampm[3].toLowerCase()
    if (h >= 1 && h <= 12 && m >= 0 && m < 60) {
      if (mer === 'pm' && h < 12) h += 12
      if (mer === 'am' && h === 12) h = 0
      return { h, m }
    }
  }

  const mil = sentence.match(/\b(?:at|by)\s+([01]?\d|2[0-3]):([0-5]\d)\b/i)
  if (mil) {
    return { h: parseInt(mil[1], 10), m: parseInt(mil[2], 10) }
  }

  return { h: defaultHour, m: defaultMin }
}

function parseDateInSentence(sentence: string, postedAtIso: string, type: ItemType): Date | null {
  const ref = new Date(postedAtIso)
  if (Number.isNaN(ref.getTime())) return null

  const defaultHour = type === 'exam' || type === 'quiz' ? 9 : 23
  const defaultMin = type === 'exam' || type === 'quiz' ? 0 : 59
  const { h, m } = parseTimeInSentence(sentence, defaultHour, defaultMin)

  const resolveYear = (monthIdx: number, day: number, explicitYear?: string): number => {
    if (explicitYear) {
      const y = parseInt(explicitYear, 10)
      return y < 100 ? 2000 + y : y
    }
    let y = ref.getFullYear()
    const cand = new Date(y, monthIdx, day, h, m, 0)
    // Handle Dec -> Jan year rollover
    if (cand.getTime() < ref.getTime() - 60 * 86400_000) y += 1
    return y
  }

  // 1) DD(st|nd|rd|th) Month [YYYY] — e.g. "Monday 30th November", "21st November 2026", "10 Nov,2026"
  const dm = sentence.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:[\s,]+(\d{4}))?\b/i
  )
  if (dm) {
    const day = parseInt(dm[1], 10)
    const month = MONTHS[dm[2].toLowerCase()]
    if (month !== undefined && day >= 1 && day <= 31) {
      const year = resolveYear(month, day, dm[3])
      return new Date(year, month, day, h, m, 0)
    }
  }

  // 2) Month DD(st|nd|rd|th) [, YYYY] — e.g. "November 30", "Dec 6, 2026", "October 29th"
  const md = sentence.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:[\s,]+(\d{4}))?\b/i
  )
  if (md) {
    const month = MONTHS[md[1].toLowerCase()]
    const day = parseInt(md[2], 10)
    if (month !== undefined && day >= 1 && day <= 31) {
      const year = resolveYear(month, day, md[3])
      return new Date(year, month, day, h, m, 0)
    }
  }

  // 3) DD/MM[/YYYY] (Pakistani/LUMS date convention, e.g. "30/11" or "06/12/2026")
  const slash = sentence.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/)
  if (slash) {
    const day = parseInt(slash[1], 10)
    const month = parseInt(slash[2], 10) - 1
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      const year = resolveYear(month, day, slash[3])
      return new Date(year, month, day, h, m, 0)
    }
  }

  // 4) Relative: "tomorrow" / "tonight"
  if (/\btomorrow\b/i.test(sentence)) {
    const d = new Date(ref)
    d.setDate(d.getDate() + 1)
    d.setHours(h, m, 0, 0)
    return d
  }
  if (/\btonight\b/i.test(sentence)) {
    const d = new Date(ref)
    d.setHours(23, 59, 0, 0)
    return d
  }

  // 5) Relative weekday: "by Friday", "this Monday", "next Tuesday"
  const wd = sentence.match(
    /\b(?:(next|this)\s+|(?:by|on|before|until)\s+)(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun)\b/i
  )
  if (wd) {
    const isNext = (wd[1] || '').toLowerCase() === 'next'
    const targetDow = WEEKDAYS[wd[2].toLowerCase()]
    if (targetDow !== undefined) {
      const d = new Date(ref)
      let diff = (targetDow - d.getDay() + 7) % 7
      if (diff === 0) diff = 7
      if (isNext && diff < 4) diff += 7
      d.setDate(d.getDate() + diff)
      d.setHours(h, m, 0, 0)
      return d
    }
  }

  return null
}

function extractFirstSubmissionLink(text: string): string | undefined {
  const m = text.match(/https?:\/\/(?:forms\.office\.com|docs\.google\.com\/forms|forms\.gle|www\.gradescope\.com)[^\s<>)"']+/i)
  return m ? m[0].replace(/[),.;:]+$/, '') : undefined
}

/**
 * Deterministically scans authoritative course Announcements, Instructor Piazza posts,
 * Course Slack `#announcements` / `@channel` notices, and Course Emails for prose-only
 * deadlines (like `MATH 101 · PSET 12` Google/MS Form submissions or announced quizzes)
 * that instructors didn't add to the Sakai Assignments tool.
 */
export function extractProseDeadlines(data: SourceData, nowMs = Date.now()): DeadlineItem[] {
  const docs: CandidateDoc[] = []

  // 1) LMS Course Announcements
  for (const a of data.announcements) {
    if (!a.courseId) continue
    docs.push({
      uid: `ann:${a.id}`,
      source: 'lms',
      viaLabel: 'Announcement',
      courseId: a.courseId,
      title: a.title,
      body: a.body,
      links: a.links,
      postedAt: a.postedAt,
      url: a.url
    })
  }

  // 2) Instructor / Pinned Piazza Notes
  for (const p of data.piazza ?? []) {
    if (!p.courseId || (!p.instructor && !p.pinned)) continue
    docs.push({
      uid: `pz:${p.id}`,
      source: 'piazza',
      viaLabel: 'Piazza',
      courseId: p.courseId,
      title: p.subject,
      body: p.body || p.snippet,
      links: p.links,
      postedAt: p.postedAt,
      url: p.url
    })
  }

  // 3) Authoritative Course Slack Announcements (#announcements or @channel/@here)
  for (const s of data.slack) {
    if (!s.courseId) continue
    const isAnnChannel = /announce/i.test(s.channel) || /@(channel|everyone|here)\b/i.test(s.text)
    if (!isAnnChannel) continue
    const firstLine = s.text.split('\n').find((l) => l.trim() && !/^@(channel|here|everyone)$/i.test(l.trim())) ?? ''
    docs.push({
      uid: `sl:${s.id}`,
      source: 'slack',
      viaLabel: 'Slack',
      courseId: s.courseId,
      title: firstLine.slice(0, 120),
      body: s.text,
      links: s.links,
      postedAt: s.postedAt,
      url: s.url
    })
  }

  // 4) Course-linked Outlook Emails
  for (const e of data.emails) {
    if (!e.courseId) continue
    docs.push({
      uid: `em:${e.id}`,
      source: 'outlook',
      viaLabel: 'Mail',
      courseId: e.courseId,
      title: e.subject,
      body: e.body || e.preview,
      links: e.links,
      postedAt: e.receivedAt,
      url: e.url
    })
  }

  // Build lookup of existing structured deadlines & graded items per course so we never duplicate
  const existingKeys = new Set<string>()
  for (const item of data.items) {
    if (!item.courseId) continue
    existingKeys.add(`${item.courseId}|${normAssessmentKey(item.title)}`)
  }
  const gradedKeys = new Set<string>()
  for (const g of data.grades) {
    if (!g.courseId || g.score === null) continue
    gradedKeys.add(`${g.courseId}|${normAssessmentKey(g.title)}`)
  }

  // Sort newest posts first so deadline extensions override older announcements for the same item
  docs.sort((a, b) => b.postedAt.localeCompare(a.postedAt))

  const detected: DeadlineItem[] = []
  const cutoffPastMs = nowMs - 3 * 86400_000 // Don't surface ancient announcements older than 3 days past due
  const maxFutureMs = nowMs + 90 * 86400_000

  for (const doc of docs) {
    if (NOISE_TITLE_RE.test(doc.title)) continue
    if (/no\s+(?:form\s+)?submission\s+for\s+this/i.test(doc.body)) continue

    const sentences = `${doc.title}.\n${doc.body}`
      .split(/(?<=[.!?])\s+|\r?\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 10)

    for (const sentence of sentences) {
      if (!TRIGGER_RE.test(sentence)) continue
      if (NOISE_SENTENCE_RE.test(sentence)) continue

      const assessment = extractAssessmentTitle(doc.title, sentence)
      if (!assessment) continue

      const key = `${doc.courseId}|${normAssessmentKey(assessment.title)}`
      if (existingKeys.has(key) || gradedKeys.has(key)) continue

      const dueDate = parseDateInSentence(sentence, doc.postedAt, assessment.type)
      if (!dueDate || Number.isNaN(dueDate.getTime())) continue
      const dueMs = dueDate.getTime()
      if (dueMs < cutoffPastMs || dueMs > maxFutureMs) continue

      existingKeys.add(key)
      const formUrl = extractFirstSubmissionLink(doc.body)
      const richBody = formatRichContent(doc.body)
      const mergedLinks: InboxLink[] = [...(doc.links ?? [])]
      for (const lk of richBody.links) {
        if (!mergedLinks.some((x) => x.url === lk.url)) mergedLinks.push(lk)
      }
      const cleanBody = richBody.text || doc.body.trim()
      const fullDescription =
        doc.title && !cleanBody.toLowerCase().startsWith(doc.title.toLowerCase())
          ? `${doc.title}\n\n${cleanBody}`
          : cleanBody

      detected.push({
        id: `prose-${shortHash(key)}`,
        courseId: doc.courseId,
        title: assessment.title,
        type: assessment.type,
        due: dueDate.toISOString(),
        source: doc.source,
        url: formUrl ?? doc.url,
        description: fullDescription.slice(0, 20_000),
        links: mergedLinks.length > 0 ? mergedLinks : undefined,
        submitted: false,
        autoDetected: doc.viaLabel
      })
      break
    }
  }

  return detected
}
