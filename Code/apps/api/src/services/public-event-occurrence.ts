export interface RecurrenceRule {
  type?: string
  interval?: number
  unit?: string
  weekDays?: number[]
  weekOffsetDays?: number
  monthWeeks?: number[]
  endType?: string
  endDate?: string
  endCount?: number
  exceptions?: string[]
}

export interface PublicEventOccurrence {
  id: string
  user_id: string
  title: string
  description: string | null
  meeting_link: string | null
  location: string | null
  start_time: string
  end_time: string
  source_type: string
  source_id: string | null
  external_event_id?: string | null
  is_public: boolean
  recurrence_rule: RecurrenceRule | null
  recurrence_id: string | null
  series_id: string | null
  original_start_time: string | null
}

export interface PublicTimeItemSeries {
  id: string
  user_id: string
  status: 'active' | 'completed'
  anchor_start: string
  latest_event_id: string | null
  recurrence_rule: RecurrenceRule
}

export const PUBLIC_EVENT_FIELDS = 'id, user_id, title, description, meeting_link, location, start_time, end_time, source_type, source_id, external_event_id, is_public, recurrence_rule, recurrence_id, series_id, original_start_time'
export const PUBLIC_SERIES_FIELDS = 'id, user_id, status, anchor_start, latest_event_id, recurrence_rule'

const DAY_MS = 24 * 60 * 60 * 1000
const RECURRENCE_MAX_LOOKAHEAD_DAYS = 365 * 20
const ensureUTC = (ts: string) =>
  ts && !ts.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(ts) ? ts + 'Z' : ts

function getRecurrenceWeekdayIndex(date: Date): number {
  return (date.getUTCDay() + 6) % 7
}

function getWeekOfMonth(date: Date): number {
  return Math.floor((date.getUTCDate() - 1) / 7) + 1
}

function isRecurringOccurrenceDate(candidate: Date, baseStart: Date, rule: RecurrenceRule): boolean {
  const dayDiff = Math.floor((candidate.getTime() - baseStart.getTime()) / DAY_MS)
  if (dayDiff < 0) return false

  if (rule.type === 'weekly' || rule.type === 'biweekly') {
    const interval = rule.type === 'biweekly' ? 14 : 7
    return dayDiff % interval === 0 && getRecurrenceWeekdayIndex(candidate) === getRecurrenceWeekdayIndex(baseStart)
  }
  if (rule.type === 'monthly') return candidate.getUTCDate() === baseStart.getUTCDate()
  if (rule.type === 'monthlyWeek') {
    if (getRecurrenceWeekdayIndex(candidate) !== getRecurrenceWeekdayIndex(baseStart)) return false
    const allowedWeeks = rule.monthWeeks?.length ? rule.monthWeeks : [getWeekOfMonth(baseStart)]
    return allowedWeeks.includes(getWeekOfMonth(candidate))
  }
  if (rule.type !== 'custom') return false

  const interval = rule.interval || 1
  const unit = rule.unit || 'week'
  if (unit === 'day') return dayDiff % interval === 0
  if (unit === 'week') {
    const allowedWeekDays = rule.weekDays?.length ? rule.weekDays : [getRecurrenceWeekdayIndex(baseStart)]
    const weekDiff = Math.floor((dayDiff + (rule.weekOffsetDays ?? getRecurrenceWeekdayIndex(baseStart))) / 7)
    return weekDiff % interval === 0 && allowedWeekDays.includes(getRecurrenceWeekdayIndex(candidate))
  }
  const monthDiff = (candidate.getUTCFullYear() - baseStart.getUTCFullYear()) * 12 + candidate.getUTCMonth() - baseStart.getUTCMonth()
  return candidate.getUTCDate() === baseStart.getUTCDate() && monthDiff % interval === 0
}

/** Return the zero-based scheduled index, counting even excluded dates toward endCount. */
export function scheduledOccurrenceIndex(baseStart: Date, start: Date, rule: RecurrenceRule): number | null {
  const days = (start.getTime() - baseStart.getTime()) / DAY_MS
  if (!Number.isInteger(days) || days < 0 || days > RECURRENCE_MAX_LOOKAHEAD_DAYS) return null
  const date = start.toISOString().slice(0, 10)
  if (rule.exceptions?.includes(date) || (rule.endType === 'on' && rule.endDate && date > rule.endDate)
    || !isRecurringOccurrenceDate(start, baseStart, rule)) return null
  let index = 0
  for (let offset = 0; offset < days; offset++) {
    if (isRecurringOccurrenceDate(new Date(baseStart.getTime() + offset * DAY_MS), baseStart, rule)) index++
  }
  return rule.endType === 'after' && rule.endCount !== undefined && index >= rule.endCount ? null : index
}

/** Show the ongoing occurrence, otherwise the next one, or the final one of an ended series. */
export function resolveCurrentOccurrence(
  startTime: string,
  endTime: string,
  rule: RecurrenceRule | null | undefined,
  now: Date = new Date(),
): { start: string; end: string } | null {
  const baseStart = new Date(ensureUTC(startTime))
  const baseEnd = new Date(ensureUTC(endTime))
  const durationMs = baseEnd.getTime() - baseStart.getTime()
  if (!rule?.type || rule.type === 'none' || Number.isNaN(baseStart.getTime()) || !Number.isFinite(durationMs) || durationMs <= 0) {
    return { start: ensureUTC(startTime), end: ensureUTC(endTime) }
  }

  const endDate = rule.endType === 'on' && rule.endDate ? new Date(`${rule.endDate}T23:59:59Z`) : null
  const exceptionDates = new Set(rule.exceptions || [])
  const maxCount = rule.endType === 'after' && rule.endCount ? rule.endCount : Infinity
  let lastOccurrenceStart: Date | null = null
  let matchedCount = 0
  for (let offset = 0; offset <= RECURRENCE_MAX_LOOKAHEAD_DAYS; offset++) {
    const candidate = new Date(baseStart.getTime() + offset * DAY_MS)
    if (endDate && candidate > endDate) break
    if (!isRecurringOccurrenceDate(candidate, baseStart, rule)) continue
    if (++matchedCount > maxCount) break
    if (exceptionDates.has(candidate.toISOString().slice(0, 10))) continue
    lastOccurrenceStart = candidate
    const occurrenceEnd = new Date(candidate.getTime() + durationMs)
    if (occurrenceEnd > now) return { start: candidate.toISOString(), end: occurrenceEnd.toISOString() }
  }
  return lastOccurrenceStart
    ? { start: lastOccurrenceStart.toISOString(), end: new Date(lastOccurrenceStart.getTime() + durationMs).toISOString() }
    : null
}

export function resolveConditionalPublicOccurrence<T extends { id: string; start_time: string; end_time: string }>(
  event: T,
  series: PublicTimeItemSeries,
  now: Date = new Date(),
): T {
  if (series.status !== 'active' || event.id !== series.latest_event_id || new Date(event.end_time) > now) return event
  const durationMs = new Date(event.end_time).getTime() - new Date(event.start_time).getTime()
  if (!Number.isFinite(durationMs) || durationMs <= 0 || Number.isNaN(new Date(series.anchor_start).getTime())) {
    throw new Error('Public recurrence schedule is invalid')
  }
  const anchorEnd = new Date(new Date(series.anchor_start).getTime() + durationMs).toISOString()
  // Conditional series skip elapsed windows; never resurrect an ungenerated window already in progress.
  const occurrence = resolveCurrentOccurrence(series.anchor_start, anchorEnd, series.recurrence_rule, new Date(now.getTime() + durationMs))
  if (!occurrence) throw new Error('Active public recurrence has no scheduled occurrence')
  return { ...event, start_time: occurrence.start, end_time: occurrence.end }
}

export function resolvePublicSeriesOccurrence(
  base: PublicEventOccurrence,
  overrides: PublicEventOccurrence[],
  now: Date = new Date(),
): PublicEventOccurrence | null {
  const rule = base.recurrence_rule
  const occurrence = resolveCurrentOccurrence(base.start_time, base.end_time, rule ? {
    ...rule,
    exceptions: [...new Set([
      ...(rule.exceptions || []),
      ...overrides.flatMap(event => event.original_start_time ? [event.original_start_time.slice(0, 10)] : []),
    ])],
  } : rule, now)
  const candidates = [
    ...(occurrence ? [{ ...base, start_time: occurrence.start, end_time: occurrence.end }] : []),
    ...overrides,
  ]
  const upcoming = candidates.filter(event => new Date(event.end_time) > now)
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())
  return upcoming[0] || candidates.sort((a, b) => new Date(b.end_time).getTime() - new Date(a.end_time).getTime())[0] || null
}
