import { supabaseAdmin } from '../supabaseClient.js'
import { ApplicationError, ValidationError } from '../middleware/error-handler.js'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function discordId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{17,20}$/.test(value)) throw new ValidationError('Invalid Discord ID')
  return value
}

export function discordInvite(value: unknown): string {
  if (typeof value !== 'string') throw new ValidationError('Enter a Discord server invite URL')
  let url: URL
  try { url = new URL(value) } catch { throw new ValidationError('Enter a valid Discord server invite URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || !((url.hostname === 'discord.gg' && /^\/[\w-]+\/?$/.test(url.pathname))
      || (url.hostname === 'discord.com' && /^\/invite\/[\w-]+\/?$/.test(url.pathname)))) {
    throw new ValidationError('Use an https://discord.gg/ or https://discord.com/invite/ URL')
  }
  return url.origin + url.pathname.replace(/\/$/, '')
}

export function discordImportRecurrence(value: unknown): { start: string; rule: Record<string, unknown> } {
  const unsupported = () => new ValidationError('This Discord recurrence cannot be imported as a series without changing its schedule.')
  if (!isRecord(value) || typeof value.start !== 'string' || !Number.isFinite(Date.parse(value.start))) throw unsupported()
  if (value.end != null || value.count != null
    || (Array.isArray(value.byYearDay) && value.byYearDay.length)
    || (Array.isArray(value.byMonth) && value.byMonth.length)
    || (Array.isArray(value.byMonthDay) && value.byMonthDay.length)) throw unsupported()
  const start = new Date(value.start)
  const weekday = (start.getUTCDay() + 6) % 7
  const days = value.byWeekday == null ? [] : value.byWeekday
  const nthDays = value.byNWeekday == null ? [] : value.byNWeekday
  if (!Array.isArray(days) || !Array.isArray(nthDays)
    || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)
    || !Number.isInteger(value.interval) || Number(value.interval) < 1 || Number(value.interval) > 99) throw unsupported()
  const interval = Number(value.interval)
  let rule: Record<string, unknown>
  if (value.frequency === 3 && nthDays.length === 0) {
    if (days.length) {
      if (interval !== 1 || !days.includes(weekday)) throw unsupported()
      rule = { type: 'custom', unit: 'week', interval: 1, weekDays: days }
    } else rule = { type: 'custom', unit: 'day', interval }
  } else if (value.frequency === 2 && nthDays.length === 0 && days.length <= 1 && (!days.length || days[0] === weekday)) {
    rule = { type: 'custom', unit: 'week', interval, weekDays: [weekday] }
  } else if (value.frequency === 1 && interval === 1 && days.length === 0) {
    if (nthDays.length === 0) rule = { type: 'monthly' }
    else {
      const nth = nthDays[0]
      if (nthDays.length !== 1 || !isRecord(nth) || nth.day !== weekday
        || !Number.isInteger(nth.n) || Number(nth.n) < 1 || Number(nth.n) > 4
        || Math.floor((start.getUTCDate() - 1) / 7) + 1 !== nth.n) throw unsupported()
      rule = { type: 'monthlyWeek', monthWeeks: [nth.n] }
    }
  } else throw unsupported()
  return { start: start.toISOString(), rule: { ...rule, endType: 'never' } }
}

export interface DiscordExportSource {
  title: string
  description: string | null
  meeting_link: string | null
  location?: string | null
  start_time: string
  end_time: string
  recurrence_rule: unknown
  recurrence_id?: string | null
}

export function buildDiscordEvent(source: DiscordExportSource, options: {
  channelId?: string
  location?: string
  inviteUrl?: string
  singleOccurrence: boolean
  exact?: boolean
}) {
  const recurring = (isRecord(source.recurrence_rule) && source.recurrence_rule.type !== 'none') || Boolean(source.recurrence_id)
  if (recurring && !options.singleOccurrence) {
    throw new ValidationError('Confirm exporting only the displayed occurrence. Recurring series are not exported automatically.')
  }
  if (!source.title.trim() || source.title.length > 100) throw new ValidationError('Discord event titles must contain 1-100 characters')
  const utc = (value: string) => /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`
  const start = Date.parse(utc(source.start_time))
  const end = Date.parse(utc(source.end_time))
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= Date.now() || end <= start) {
    throw new ValidationError('Discord requires a future start and an end after the start. Choose an upcoming saved event.')
  }
  let description = source.description || ''
  const append = (line: string) => {
    if (!description.includes(line)) description = description ? `${description}\n\n${line}` : line
  }
  const link = source.meeting_link?.trim()
    || (/^https?:\/\//i.test(source.location?.trim() || '') ? source.location?.trim() : undefined)
  if (link) {
    let url: URL
    try { url = new URL(link) } catch { throw new ValidationError('The saved meeting link is invalid') }
    if (!['https:', 'http:'].includes(url.protocol)) throw new ValidationError('Meeting links must use HTTP or HTTPS')
    if (!options.exact) append(link)
  }
  if (options.inviteUrl) {
    const invite = discordInvite(options.inviteUrl)
    if (!description.includes(invite)) append(`Join the Discord server: ${invite}`)
  }
  if (description.length > 1000) throw new ValidationError('Discord descriptions allow 1000 characters including the meeting link and invite. Shorten the saved description before exporting.')
  const location = options.channelId ? undefined : options.location?.trim() || link || source.location?.trim()
  if (!options.channelId && (!location || location.length > 100)) {
    throw new ValidationError('Enter an external location of 1-100 characters. The full meeting link will remain in the description.')
  }
  return {
    name: source.title, description, startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(),
    channelId: options.channelId, location,
  }
}

export async function callDiscordBot(userId: string, operation: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const { data: integration, error } = await supabaseAdmin.from('discord_integrations')
    .select('discord_user_id').eq('user_id', userId).eq('is_active', true).eq('bot_verified', true).maybeSingle()
  if (error) throw error
  if (!integration?.discord_user_id) throw new ApplicationError('Connect and verify your Discord account first', 409, 'DISCORD_NOT_CONNECTED')
  const secret = process.env.BOT_API_SECRET
  if (!secret) throw new ApplicationError('Discord bot connection is not configured', 503, 'DISCORD_UNAVAILABLE')
  let response: globalThis.Response
  try {
    response = await fetch(`${process.env.BOT_API_URL || 'http://localhost:3002'}/scheduled-events/${operation}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bot-Secret': secret },
      body: JSON.stringify({ ...payload, discordUserId: integration.discord_user_id }),
      signal: AbortSignal.timeout(20000),
    })
  } catch {
    throw new ApplicationError('The Discord bot did not respond. If exporting, check Discord before retrying; creation may have completed.', 502, 'DISCORD_UNCERTAIN')
  }
  let data: unknown
  try { data = await response.json() } catch {
    throw new ApplicationError('The Discord bot returned an unreadable response. If exporting, check Discord before retrying.', 502, 'DISCORD_UNCERTAIN')
  }
  if (!response.ok) {
    const status = [400, 403, 404, 409, 429, 503].includes(response.status) ? response.status : 502
    const message = isRecord(data) && typeof data.message === 'string'
      ? data.message.replace(/[\r\n]/g, ' ').slice(0, 500) : 'Discord operation failed'
    throw new ApplicationError(message, status, 'DISCORD_ERROR')
  }
  if (!isRecord(data)) throw new ApplicationError('Invalid response from the Discord bot', 502, 'DISCORD_ERROR')
  return data
}
