import { supabaseAdmin } from '../supabaseClient.js'
import { sanitizeUUID } from '../middleware/validation.js'
import {
  PUBLIC_EVENT_FIELDS,
  PUBLIC_SERIES_FIELDS,
  resolveConditionalPublicOccurrence,
  resolveCurrentOccurrence,
  resolvePublicSeriesOccurrence,
  type PublicEventOccurrence,
  type PublicTimeItemSeries,
} from './public-event-occurrence.js'

interface PublicCalendarMeeting {
  id: string
  title: string
  description: string | null
  start_time: string
  end_time: string
  duration_minutes: number
  meeting_link: string | null
  recurrence_rule: PublicEventOccurrence['recurrence_rule']
  calendars: { hash: string; title: string; visibility: string }
}

export type PublicSuccessor =
  | { kind: 'event'; event: PublicEventOccurrence; match: 'series' | 'location' }
  | { kind: 'calendar'; meeting: PublicCalendarMeeting; match: 'location' }

const PAGE_SIZE = 200

function importedSeriesId(event: PublicEventOccurrence): string | null {
  if (event.source_type !== 'google_public_url' || !event.source_id || !event.external_event_id) return null
  const match = /^(.*)_\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.exec(event.external_event_id)
  return match?.[1] || null
}

async function findEvents(column: string, value: string, owner?: string, sourceType?: string): Promise<PublicEventOccurrence[]> {
  const events: PublicEventOccurrence[] = []
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = supabaseAdmin.from('user_events').select(PUBLIC_EVENT_FIELDS)
      .eq('is_public', true).eq(column, value)
    if (owner) query = query.eq('user_id', owner)
    if (sourceType) query = query.eq('source_type', sourceType)
    const { data, error } = await query.order('id').range(offset, offset + PAGE_SIZE - 1)
    if (error) throw error
    events.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) return events
  }
}

async function findCalendarMeetings(link: string): Promise<PublicCalendarMeeting[]> {
  const meetings: PublicCalendarMeeting[] = []
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabaseAdmin.from('meetings')
      .select('id, title, description, start_time, end_time, duration_minutes, meeting_link, recurrence_rule, calendars!inner(hash, title, visibility)')
      .eq('meeting_link', link).eq('calendars.visibility', 'public')
      .order('id').range(offset, offset + PAGE_SIZE - 1)
    if (error) throw error
    for (const row of data || []) {
      const related: unknown = row.calendars
      const calendar: unknown = Array.isArray(related) ? related[0] : related
      if (!calendar || typeof calendar !== 'object' || !('hash' in calendar) || !('title' in calendar) || !('visibility' in calendar) ||
        typeof calendar.hash !== 'string' || typeof calendar.title !== 'string' || typeof calendar.visibility !== 'string') {
        throw new Error('Public calendar meeting has invalid calendar details')
      }
      meetings.push({ ...row, calendars: { hash: calendar.hash, title: calendar.title, visibility: calendar.visibility } })
    }
    if (!data || data.length < PAGE_SIZE) return meetings
  }
}

async function suspendedTargets(ids: string[]): Promise<Set<string>> {
  const suspended = new Set<string>()
  for (let offset = 0; offset < ids.length; offset += PAGE_SIZE) {
    const { data, error } = await supabaseAdmin.from('public_event_moderation_state')
      .select('target_type, target_id').eq('is_suspended', true)
      .in('target_id', ids.slice(offset, offset + PAGE_SIZE))
    if (error) throw error
    for (const row of data || []) suspended.add(`${row.target_type}:${row.target_id}`)
  }
  return suspended
}

async function resolveEvent(event: PublicEventOccurrence, now: Date): Promise<PublicEventOccurrence | null> {
  if (event.recurrence_id) {
    const { data, error } = await supabaseAdmin.from('time_item_recurrences')
      .select(PUBLIC_SERIES_FIELDS).eq('id', event.recurrence_id).eq('user_id', event.user_id).maybeSingle()
    if (error) throw error
    if (!data) throw new Error('Public recurrence state is unavailable')
    const series: PublicTimeItemSeries = data
    if (series.latest_event_id !== event.id) return null
    return resolveConditionalPublicOccurrence(event, series, now)
  }
  if (event.recurrence_rule?.type && event.recurrence_rule.type !== 'none') {
    const overrides = await findEvents('series_id', event.id, event.user_id)
    const suspended = await suspendedTargets(overrides.flatMap(item => [item.id, ...(sanitizeUUID(item.external_event_id) ? [item.external_event_id!] : [])]))
    const exceptions = overrides.flatMap(item => item.original_start_time ? [item.original_start_time.slice(0, 10)] : [])
    const base = { ...event, recurrence_rule: { ...event.recurrence_rule, exceptions: [...(event.recurrence_rule.exceptions || []), ...exceptions] } }
    return resolvePublicSeriesOccurrence(base, overrides.filter(item =>
      !suspended.has(`user_event:${item.id}`) &&
      !(item.source_type === 'coordination_calendar' && item.external_event_id && suspended.has(`meeting:${item.external_event_id}`)),
    ), now)
  }
  return event
}

export async function findPublicEventSuccessor(
  original: { id: string; meeting_link: string | null; location: string | null; event?: PublicEventOccurrence },
  now: Date,
): Promise<PublicSuccessor | null> {
  const candidates = new Map<string, PublicEventOccurrence>()
  const calendarCandidates = new Map<string, PublicCalendarMeeting>()
  const seriesId = original.event ? importedSeriesId(original.event) : null
  if (seriesId && original.event?.source_id) {
    for (const event of await findEvents('source_id', original.event.source_id, original.event.user_id, 'google_public_url')) {
      if (importedSeriesId(event) === seriesId) candidates.set(event.id, event)
    }
  }

  const locations = new Set([original.meeting_link, original.location].flatMap(value => value?.trim() ? [value.trim()] : []))
  for (const value of locations) {
    for (const column of ['meeting_link', 'location']) {
      for (const event of await findEvents(column, value)) candidates.set(event.id, event)
    }
    for (const meeting of await findCalendarMeetings(value)) calendarCandidates.set(meeting.id, meeting)
  }

  candidates.delete(original.id)
  calendarCandidates.delete(original.id)
  const suspended = await suspendedTargets([
    ...candidates.keys(),
    ...calendarCandidates.keys(),
    ...Array.from(candidates.values()).flatMap(event => sanitizeUUID(event.external_event_id) ? [event.external_event_id!] : []),
  ])
  const successors: PublicSuccessor[] = []
  for (const event of candidates.values()) {
    if (suspended.has(`user_event:${event.id}`)) continue
    if (event.source_type === 'coordination_calendar' && event.external_event_id && suspended.has(`meeting:${event.external_event_id}`)) continue
    const resolved = await resolveEvent(event, now)
    if (!resolved || new Date(resolved.end_time) <= now) continue
    successors.push({
      kind: 'event',
      event: resolved,
      match: seriesId && importedSeriesId(event) === seriesId && event.source_id === original.event?.source_id && event.user_id === original.event.user_id
        ? 'series' : 'location',
    })
  }
  for (const meeting of calendarCandidates.values()) {
    if (suspended.has(`meeting:${meeting.id}`)) continue
    const occurrence = resolveCurrentOccurrence(meeting.start_time, meeting.end_time, meeting.recurrence_rule, now)
    if (occurrence && new Date(occurrence.end) > now) {
      successors.push({ kind: 'calendar', meeting: { ...meeting, start_time: occurrence.start, end_time: occurrence.end }, match: 'location' })
    }
  }
  successors.sort((a, b) => {
    if (a.match !== b.match) return a.match === 'series' ? -1 : 1
    const aStart = a.kind === 'event' ? a.event.start_time : a.meeting.start_time
    const bStart = b.kind === 'event' ? b.event.start_time : b.meeting.start_time
    return new Date(aStart).getTime() - new Date(bStart).getTime()
  })
  return successors[0] || null
}
