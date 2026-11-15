import type { CalendarEvent, DeadlineItem } from '../../shared/types'
import { guessType, shortHash } from './common'

interface IcsEvent {
  uid?: string
  summary?: string
  description?: string
  location?: string
  start?: string
  end?: string
  categories?: string
}

function parseIcsDate(value: string, params: string): string | undefined {
  // 20261114T235500Z | 20261114T235500 (floating/TZID -> treat as local) | 20261114
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/)
  if (!m) return undefined
  const [, y, mo, d, h = '23', mi = '59', s = '00', z] = m
  const isDateOnly = !value.includes('T') || params.includes('VALUE=DATE')
  if (z) return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)).toISOString()
  if (isDateOnly) return new Date(+y, +mo - 1, +d, 23, 59, 0).toISOString()
  return new Date(+y, +mo - 1, +d, +h, +mi, +s).toISOString()
}

function unescape(v: string): string {
  return v.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\')
}

export function parseIcs(text: string): IcsEvent[] {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/)
  const events: IcsEvent[] = []
  let cur: IcsEvent | null = null
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') cur = {}
    else if (line === 'END:VEVENT') {
      if (cur) events.push(cur)
      cur = null
    } else if (cur) {
      const idx = line.indexOf(':')
      if (idx < 0) continue
      const [name, ...paramParts] = line.slice(0, idx).split(';')
      const params = paramParts.join(';')
      const value = line.slice(idx + 1)
      switch (name.toUpperCase()) {
        case 'UID':
          cur.uid = value
          break
        case 'SUMMARY':
          cur.summary = unescape(value)
          break
        case 'DESCRIPTION':
          cur.description = unescape(value)
          break
        case 'LOCATION':
          cur.location = unescape(value)
          break
        case 'CATEGORIES':
          cur.categories = unescape(value)
          break
        case 'DTSTART':
          cur.start = parseIcsDate(value, params)
          break
        case 'DTEND':
          cur.end = parseIcsDate(value, params)
          break
      }
    }
  }
  return events
}

/**
 * Turn calendar events into deadlines (things that look like due dates / exams)
 * and regular events (everything else).
 */
export function icsToItems(
  events: IcsEvent[],
  source: 'lms',
  courseFor: (text: string) => string | undefined
): { items: DeadlineItem[]; events: CalendarEvent[] } {
  const items: DeadlineItem[] = []
  const evs: CalendarEvent[] = []
  for (const e of events) {
    if (!e.start || !e.summary) continue
    const id = `lms-ics-${shortHash(e.uid ?? e.summary + e.start)}`
    const text = `${e.summary} ${e.categories ?? ''} ${e.description ?? ''}`
    const courseId = courseFor(text)
    const isDeadline =
      /\b(due|deadline|submission|quiz|exam|mid\s*-?term|final|assignment)\b/i.test(text) ||
      !e.end ||
      e.end === e.start
    if (isDeadline) {
      items.push({
        id,
        courseId,
        title: e.summary.replace(/^due:?\s*/i, ''),
        type: guessType(e.summary),
        due: e.start,
        source,
        description: e.description?.slice(0, 500)
      })
    } else {
      evs.push({ id, title: e.summary, start: e.start, end: e.end ?? e.start, location: e.location, courseId, source })
    }
  }
  return { items, events: evs }
}
