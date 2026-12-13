import { getRecurringEventStartsInRange, normalizeRecurrenceRule } from '../lib/recurrence'
import { isMutationRequest } from '../lib/ai-evaluation'
import type { UserEventRecord } from './time-management-event-reconciliation'
import { findTimeItemDurationByTitle, inferRequestedTimezoneForAiResponse } from './time-management-page-helpers'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_WINDOW_MS = 35 * DAY_MS
const MAX_RANGE_DAYS = 366 * 20
const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
]

interface DurationHistoryMessage {
  role: 'user' | 'assistant'
  content: string
}

interface DurationRequest {
  text: string
  rangeText: string
}

interface DurationWindow {
  windowStart: string
  windowEnd: string
}

interface ScheduledOccurrence {
  event: UserEventRecord
  key: string
  startMs: number
  endMs: number
}

interface ScheduleSummaryRequest {
  rangeText: string
  byDay: boolean
  unsupportedBreakdown: boolean
}

interface ScheduleCategory {
  id: string
  label: string
}

export interface DurationWindowResponse {
  events: UserEventRecord[]
  scope: { kind: string; windowStart: string; windowEnd: string }
}

function isDurationRequest(message: string): boolean {
  return /\b(hours?|duration|time spent|how long|total time)\b/i.test(message)
    && /\b(how many|how long|total|spent|worked|developed|time|calculat(?:e|ing))\b/i.test(message)
}

export function getDurationRequest(message: string, history: DurationHistoryMessage[] = []): DurationRequest | null {
  if (isMutationRequest(message)) return null
  const directRequest = isDurationRequest(message)
  const recent = history.slice(-12)
  let previousRequestIndex = -1
  for (let index = recent.length - 1; index >= 0; index--) {
    if (recent[index].role === 'user' && isDurationRequest(recent[index].content)) {
      previousRequestIndex = index
      break
    }
  }
  if (previousRequestIndex < 0) return directRequest ? { text: message, rangeText: message } : null
  const followsClarification = recent.at(-1)?.role === 'assistant'
    && recent.at(-1)?.content.startsWith('To calculate scheduled time,')
  const refersToPrevious = /\b(that|those|it|same|again|recalculate)\b/i.test(message)
  if (directRequest && !followsClarification && !refersToPrevious) return { text: message, rangeText: message }
  if (!directRequest && !followsClarification && !/\b(period|range|dates?|weeks?|months?|hours?|wrong|incorrect|accurate|recalculate)\b/i.test(message)) {
    return null
  }
  const previousUserMessages = recent.slice(previousRequestIndex)
    .filter(entry => entry.role === 'user')
    .map(entry => entry.content)
  return { text: [...previousUserMessages, message].join(' '), rangeText: message }
}

function parseIsoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null
}

function parseRangeText(text: string, now: Date): { start: Date; end: Date } | null {
  const isoDates = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []
  const monthMatches = text.match(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{4}\b/gi) ?? []
  const relativeMatches = text.match(/\b(?:last|past)\s+(?:one|two|three|\d{1,2})\s+months?\b/gi) ?? []
  if ((isoDates.length > 0 ? 1 : 0) + monthMatches.length + relativeMatches.length > 1) return null
  if (isoDates.length > 0) {
    if (isoDates.length !== 2) return null
    const firstEnd = text.indexOf(isoDates[0]) + isoDates[0].length
    const betweenDates = text.slice(firstEnd, text.indexOf(isoDates[1], firstEnd))
    if (!/\b(to|through|until|and)\b/i.test(betweenDates)) return null
    const start = parseIsoDate(isoDates[0])
    const lastDay = parseIsoDate(isoDates[1])
    if (!start || !lastDay || lastDay < start) return null
    return { start, end: new Date(lastDay.getTime() + DAY_MS) }
  }

  const monthMatch = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/i.exec(text)
  if (monthMatch) {
    const month = MONTHS.indexOf(monthMatch[1].toLowerCase())
    const year = Number(monthMatch[2])
    if (year < 100) return null
    return { start: new Date(Date.UTC(year, month, 1)), end: new Date(Date.UTC(year, month + 1, 1)) }
  }

  const relativeMatch = /\b(?:last|past)\s+(one|two|three|\d{1,2})\s+months?\b/i.exec(text)
  if (!relativeMatch) return null
  const wordCounts: Record<string, number> = { one: 1, two: 2, three: 3 }
  const months = wordCounts[relativeMatch[1].toLowerCase()] ?? Number(relativeMatch[1])
  if (!Number.isInteger(months) || months < 1 || months > 24) return null
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const start = new Date(today)
  const day = start.getUTCDate()
  start.setUTCDate(1)
  start.setUTCMonth(start.getUTCMonth() - months)
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate()
  start.setUTCDate(Math.min(day, lastDay))
  return { start, end: new Date(today.getTime() + DAY_MS) }
}

export function getDurationRange(
  request: DurationRequest,
  now: Date,
): { start: Date; end: Date } | null {
  if (/\b(?:last|past|this|next|previous)\s+(?:week|year|day)\b/i.test(request.rangeText)) return null
  const currentRange = parseRangeText(request.rangeText, now)
  if (currentRange) return currentRange
  if (/\b\d{4}(?:-\d{2}-\d{2})?\b|\bq[1-4]\b|\b(?:last|past|this|next|previous)\s+\S+|\b(?:weeks?|months?|years?|quarters?|yesterday|today|tomorrow|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(request.rangeText)) return null
  return parseRangeText(request.text, now)
}

export function hasUnsupportedDurationTimezone(text: string): boolean {
  return Boolean(inferRequestedTimezoneForAiResponse(text))
    || /\b(?:local time|my time\s?zone|(?:UTC|GMT)\s*[+-]\s*\d|PST|PDT|EST|EDT|CST|CDT|MST|MDT|CET|CEST)\b/i.test(text)
}

async function readDurationEvents(
  range: { start: Date; end: Date },
  fetchWindow: (window: DurationWindow) => Promise<DurationWindowResponse>,
): Promise<UserEventRecord[]> {
  const startMs = range.start.getTime()
  const endMs = range.end.getTime()
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || endMs - startMs > MAX_RANGE_DAYS * DAY_MS) {
    throw new Error('The requested range must be valid and no longer than 20 years.')
  }

  const events = new Map<string, UserEventRecord>()
  for (let cursor = startMs; cursor < endMs; cursor += MAX_WINDOW_MS) {
    const window = {
      windowStart: new Date(cursor).toISOString(),
      windowEnd: new Date(Math.min(cursor + MAX_WINDOW_MS, endMs)).toISOString(),
    }
    const result = await fetchWindow(window)
    if (!Array.isArray(result.events) || result.scope?.kind !== 'window'
      || result.scope.windowStart !== window.windowStart || result.scope.windowEnd !== window.windowEnd) {
      throw new Error('A time-item window was incomplete or did not match the requested period.')
    }
    for (const event of result.events) {
      if (!event || typeof event.id !== 'string' || typeof event.title !== 'string') {
        throw new Error('A time item was missing an identifier or title.')
      }
      const previous = events.get(event.id)
      if (previous && JSON.stringify(previous) !== JSON.stringify(event)) {
        throw new Error('A time item changed while the period was being read. Please retry.')
      }
      events.set(event.id, event)
    }
  }
  return Array.from(events.values())
}

function expandScheduledOccurrences(event: UserEventRecord, range: { start: Date; end: Date }): ScheduledOccurrence[] {
  const startMs = range.start.getTime()
  const endMs = range.end.getTime()
  const eventStart = Date.parse(event.start_time)
  const eventEnd = Date.parse(event.end_time)
  if (!Number.isFinite(eventStart) || !Number.isFinite(eventEnd) || eventEnd <= eventStart) {
    throw new Error('A matching time item has invalid dates, so its duration cannot be calculated.')
  }
  const duration = eventEnd - eventStart
  const rule = normalizeRecurrenceRule(event.recurrence_rule)
  if (rule.type !== 'none' && rule.endType !== 'whenCompleted'
    && endMs - eventStart > 20 * 365 * DAY_MS) {
    throw new Error('A matching recurrence exceeds the supported expansion period.')
  }
  const starts = rule.type === 'none' || rule.endType === 'whenCompleted'
    ? [event.start_time]
    : getRecurringEventStartsInRange(
      event,
      new Date(Math.floor((startMs - duration) / DAY_MS) * DAY_MS),
      range.end,
      { calendarDayCadence: true },
    )
  return starts.flatMap(value => {
    const occurrenceStart = Date.parse(value) + (rule.type === 'none' || rule.endType === 'whenCompleted' ? 0 : eventStart % 60_000)
    const clippedStart = Math.max(startMs, occurrenceStart)
    const clippedEnd = Math.min(endMs, occurrenceStart + duration)
    return clippedStart < clippedEnd ? [{ event, key: value, startMs: clippedStart, endMs: clippedEnd }] : []
  })
}

export async function calculateScheduledDuration(
  request: DurationRequest,
  range: { start: Date; end: Date },
  fetchWindow: (window: DurationWindow) => Promise<DurationWindowResponse>,
): Promise<string> {
  const events = await readDurationEvents(range, fetchWindow)
  const endMs = range.end.getTime()

  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const query = normalize(request.text)
  const titles = new Map<string, string>()
  for (const event of events) {
    const title = normalize(event.title)
    if (title && ` ${query} `.includes(` ${title} `)) titles.set(title, event.title)
  }
  if (titles.size === 0) {
    return 'To calculate scheduled time, please give the exact time-item title for this period. No matching saved title was found.'
  }
  if (titles.size > 1) {
    return `To calculate scheduled time, please specify one exact title. Several titles match: ${Array.from(titles.values()).map(title => `"${title}"`).join(', ')}.`
  }
  const [normalizedTitle, title] = Array.from(titles.entries())[0]
  const occurrences: Array<{ id: string; title: string; time: { startUtc: string; endUtc: string } }> = []
  for (const event of events) {
    if (normalize(event.title) !== normalizedTitle) continue
    for (const occurrence of expandScheduledOccurrences(event, range)) {
      occurrences.push({
        id: `${event.id}:${occurrence.key}`,
        title,
        time: { startUtc: new Date(occurrence.startMs).toISOString(), endUtc: new Date(occurrence.endMs).toISOString() },
      })
    }
  }

  const result = findTimeItemDurationByTitle(title, occurrences)
  const minutes = result?.totalMinutes ?? 0
  const formattedMinutes = Math.round(minutes * 100) / 100
  const lastDay = new Date(endMs - DAY_MS).toISOString().slice(0, 10)
  return [
    `Saved time items titled "${title}": ${formattedMinutes} minutes (${Math.round(minutes / 60 * 100) / 100} hours) across ${result?.occurrenceCount ?? 0} occurrences.`,
    `Period: ${range.start.toISOString().slice(0, 10)} through ${lastDay} (UTC, inclusive). Overlapping items are summed; only the part inside the period is counted.`,
    'This is scheduled time, not verified time worked. It covers accessible saved items returned by Time Management; inactive or removed sources and imported calendar history may be missing or out of date.',
  ].join('\n\n')
}

export function getScheduleSummaryRequest(message: string, history: DurationHistoryMessage[] = []): ScheduleSummaryRequest | null {
  const summary = /\b(?:summari[sz]\w*|breakdown|break down|overview)\b/i.test(message)
  const categories = /\b(?:categor(?:y|ies)|caterog(?:y|ies))\b/i.test(message)
  const timeItems = /\btime[\s-]*items?\b/i.test(message)
  const allHours = /\b(?:all|everything)\b/i.test(message) && /\b(?:hours?|time|spent|scheduled)\b/i.test(message)
  const previousSummary = history.at(-1)?.role === 'assistant'
    && history.at(-1)?.content.startsWith('Scheduled time summary')
  const followUp = previousSummary && /\b(?:period|range|dates?|days?|weeks?|months?|hours?|time|today|sunday|monday|recalculate|summari[sz]\w*|breakdown|distribution)\b/i.test(message)
  if (isMutationRequest(message) && !(followUp && /\bchange\s+(?:the\s+)?(?:period|date range|range)\b/i.test(message))) return null
  return (summary && (categories || timeItems || allHours)) || followUp ? {
    rangeText: message,
    byDay: /\b(?:(?:by|per|each)\s+day|daily\s+breakdown)\b/i.test(message),
    unsupportedBreakdown: /\b(?:by|per)\s+(?:week|month|source|calendar|title|item)\b/i.test(message),
  } : null
}

export function getScheduleSummaryRange(
  request: ScheduleSummaryRequest,
  displayedRange: { start: Date; end: Date },
  now: Date,
): { start: Date; end: Date } | null {
  const text = request.rangeText
  if (hasUnsupportedDurationTimezone(text)) return null
  const explicit = parseRangeText(text, now)
  if (explicit) return explicit
  if (/\b(?:last|previous|next)\s+week\b/i.test(text)) {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    const monday = today - ((now.getUTCDay() + 6) % 7) * DAY_MS
    const offset = /\bnext\s+week\b/i.test(text) ? 7 : -7
    return { start: new Date(monday + offset * DAY_MS), end: new Date(monday + (offset + 7) * DAY_MS) }
  }
  if (/\b\d{4}(?:-\d{2}-\d{2})?\b|\bq[1-4]\b|\b(?:last|past|previous|next)\s+(?:\d+|one|two|three|days?|weeks?|months?|years?|quarters?)\b|\b(?:yesterday|tomorrow|months?|years?|quarters?|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(text)) return null
  return displayedRange
}

export async function calculateScheduleSummary(options: {
  range: { start: Date; end: Date }
  now: Date
  categories: ScheduleCategory[]
  byDay?: boolean
  includeEvent: (event: UserEventRecord) => boolean
  fetchWindow: (window: DurationWindow) => Promise<DurationWindowResponse>
}): Promise<string> {
  const { range, now, categories, byDay, includeEvent, fetchWindow } = options
  const events = await readDurationEvents(range, fetchWindow)
  const occurrences = events.filter(includeEvent).flatMap(event => expandScheduledOccurrences(event, range))
  const categoryLabels = new Map(categories.map(category => [category.id, category.label]))
  const groups = new Map<string, { label: string; pastMs: number; futureMs: number }>()
  const days = new Map<string, { pastMs: number; futureMs: number }>()
  const nowMs = now.getTime()
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const mondayMs = today - ((now.getUTCDay() + 6) % 7) * DAY_MS
  let pastMs = 0
  let futureMs = 0
  let mondayToNowMs = 0
  let sundayPastMs = 0
  let sundayFutureMs = 0
  let hasMultipleCategories = false
  let missingCategory = false

  for (const occurrence of occurrences) {
    const past = Math.max(0, Math.min(occurrence.endMs, nowMs) - occurrence.startMs)
    const future = Math.max(0, occurrence.endMs - Math.max(occurrence.startMs, nowMs))
    pastMs += past
    futureMs += future
    mondayToNowMs += Math.max(0, Math.min(occurrence.endMs, nowMs) - Math.max(occurrence.startMs, mondayMs))
    const ids = Array.from(new Set(occurrence.event.category_ids ?? []))
    if (ids.length > 1) hasMultipleCategories = true
    for (const id of ids.length ? ids : ['']) {
      const label = id ? categoryLabels.get(id) : 'Uncategorized'
      if (!label) missingCategory = true
      const group = groups.get(id) ?? { label: label ?? 'Unknown category', pastMs: 0, futureMs: 0 }
      group.pastMs += past
      group.futureMs += future
      groups.set(id, group)
    }
    for (let cursor = occurrence.startMs; cursor < occurrence.endMs;) {
      const day = new Date(cursor)
      const dayEnd = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1)
      const segmentEnd = Math.min(dayEnd, occurrence.endMs)
      const segmentPast = Math.max(0, Math.min(segmentEnd, nowMs) - cursor)
      const segmentFuture = Math.max(0, segmentEnd - Math.max(cursor, nowMs))
      if (byDay) {
        const key = day.toISOString().slice(0, 10)
        const group = days.get(key) ?? { pastMs: 0, futureMs: 0 }
        group.pastMs += segmentPast
        group.futureMs += segmentFuture
        days.set(key, group)
      }
      if (day.getUTCDay() === 0) {
        sundayPastMs += segmentPast
        sundayFutureMs += segmentFuture
      }
      cursor = segmentEnd
    }
  }

  const hours = (ms: number) => {
    const value = Math.round(ms / 3_600_000 * 100) / 100
    return `${value} ${value === 1 ? 'hour' : 'hours'}`
  }
  const lastDay = new Date(range.end.getTime() - 1).toISOString().slice(0, 10)
  const categoryLines = Array.from(groups.values())
    .sort((a, b) => a.label.localeCompare(b.label))
    .map(group => `- ${group.label}: ${hours(group.pastMs)} past, ${hours(group.futureMs)} upcoming`)
  const mondayWindowOverlaps = Math.min(range.end.getTime(), nowMs) > Math.max(range.start.getTime(), mondayMs)
  return [
    `Scheduled time summary\nPeriod: ${range.start.toISOString().slice(0, 10)} through ${lastDay} (UTC, inclusive).`,
    `Overall: ${hours(pastMs)} past, ${hours(futureMs)} upcoming; ${hours(pastMs + futureMs)} total.`,
    `Categories:\n${categoryLines.length ? categoryLines.join('\n') : '- No matching time items.'}`,
    ...(byDay ? [`By day (UTC):\n${days.size ? Array.from(days.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([day, group]) => `- ${day}: ${hours(group.pastMs)} past, ${hours(group.futureMs)} upcoming`).join('\n') : '- No matching time items.'}`] : []),
    `Monday ${new Date(mondayMs).toISOString().slice(0, 10)} to ${now.toISOString()} (UTC), within this period: ${hours(mondayToNowMs)} past.${mondayWindowOverlaps ? '' : ' This window does not overlap the selected period.'}`,
    `Sundays within this period: ${hours(sundayPastMs)} past, ${hours(sundayFutureMs)} upcoming.`,
    `Scheduled time is not verified time worked. Overlapping items are summed.${hasMultipleCategories ? ' Items with multiple categories are counted in each category, but only once overall.' : ''}${missingCategory ? ' Some category names are unavailable.' : ''} Results use saved items matching the current source filter; imported history may be missing or out of date.`,
    'Ask for another date range or a daily breakdown if you want to change the calculation.',
  ].join('\n\n')
}
