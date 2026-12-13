import IcalExpander from 'ical-expander'
import { callDiscordBot, discordImportRecurrence, isRecord } from './discord-events.js'
import { supabaseAdmin } from '../supabaseClient.js'

interface Source {
  discord_guild_id: string | null
}

export async function getDiscordDefaultDuration(userId: string): Promise<number> {
  const { data, error } = await supabaseAdmin.from('users')
    .select('discord_event_default_duration_minutes').eq('id', userId).single()
  if (error) throw error
  const minutes: unknown = data?.discord_event_default_duration_minutes
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new Error('Invalid Discord default event duration')
  }
  return minutes
}

export async function fetchDiscordCalendarEvents(userId: string, source: Source, timeMin: string, timeMax: string) {
  if (!source.discord_guild_id) throw new Error('Discord calendar has no server ID')
  const { events } = await callDiscordBot(userId, 'list', { guildId: source.discord_guild_id })
  if (!Array.isArray(events)) throw new Error('Discord returned an invalid events list')
  let defaultMinutes: number | undefined
  const result: Array<{ title: string; description?: string; meeting_link?: string; location?: string; start: string; end: string; uid: string }> = []
  for (const event of events) {
    if (!isRecord(event) || typeof event.id !== 'string' || typeof event.title !== 'string' || typeof event.startTime !== 'string') {
      throw new Error('Discord returned an invalid event')
    }
    const start = Date.parse(event.startTime)
    if (event.endTime == null && defaultMinutes === undefined) defaultMinutes = await getDiscordDefaultDuration(userId)
    const duration = typeof event.endTime === 'string' ? Date.parse(event.endTime) - start
      : event.endTime == null && defaultMinutes !== undefined ? defaultMinutes * 60000 : NaN
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) {
      throw new Error(`Discord event "${event.title}" has an invalid start or end time.`)
    }
    let starts: number[] = [start]
    if (event.hasRecurrence) {
      const { rule, start: recurrenceStart } = discordImportRecurrence(event.recurrenceRule)
      const base = Date.parse(recurrenceStart)
      if (Date.parse(timeMax) - base > 9000 * 86400000) {
        throw new Error(`Discord event "${event.title}" has a recurrence too old to expand safely.`)
      }
      const format = (timestamp: number) => new Date(timestamp).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
      let recurrence: string
      if (rule.type === 'monthly') recurrence = 'FREQ=MONTHLY'
      else if (rule.type === 'monthlyWeek') {
        const day = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][new Date(base).getUTCDay()]
        recurrence = `FREQ=MONTHLY;BYDAY=${String((rule.monthWeeks as number[])[0])}${day}`
      } else if (rule.unit === 'day') recurrence = `FREQ=DAILY;INTERVAL=${String(rule.interval)}`
      else {
        const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
        recurrence = `FREQ=WEEKLY;INTERVAL=${String(rule.interval)};BYDAY=${(rule.weekDays as number[]).map(day => weekdays[day]).join(',')}`
      }
      const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:discord', `DTSTART:${format(base)}`, `DTEND:${format(base + duration)}`, `RRULE:${recurrence}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
      const expanded = new IcalExpander({ ics, maxIterations: 10000 }).between(new Date(timeMin), new Date(timeMax))
      starts = expanded.occurrences.map(occurrence => occurrence.startDate.toJSDate().getTime())
    }
    for (const timestamp of starts) {
      if (timestamp >= Date.parse(timeMax) || timestamp + duration <= Date.parse(timeMin)) continue
      result.push({
        title: event.title, description: typeof event.description === 'string' ? event.description : undefined,
        meeting_link: typeof event.meetingLink === 'string' ? event.meetingLink : undefined,
        location: typeof event.location === 'string' ? event.location : undefined,
        start: new Date(timestamp).toISOString(), end: new Date(timestamp + duration).toISOString(),
        uid: event.hasRecurrence ? `${event.id}_${new Date(timestamp).toISOString()}` : event.id,
      })
    }
  }
  return result
}
