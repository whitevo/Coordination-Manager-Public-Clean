import { createHash } from 'crypto'
import { supabaseAdmin } from '../supabaseClient.js'
import { type AuthenticatedRequest, hasCalendarEditPermissionAsync } from '../middleware/auth.js'
import { ApplicationError } from '../middleware/error-handler.js'
import { changeCalendarSlotFormat, getDatesRangeError, isAnyWeekConfig, parseCalendarDate } from './calendar-format.js'

// AI-proposed preference changes. The model only extracts intent; this module
// validates it into a proposal the user must approve, and on approval re-checks
// permission and staleness before applying it through the normal write paths.

export type PreferenceAction =
  | { type: 'set_timezone'; timezone: string; previousTimezone: string | null }
  | {
    type: 'set_calendar_type'
    calendarId: string
    calendarHash: string
    anyWeek: boolean
    startDate?: string
    endDate?: string
    configFingerprint: string
  }

export interface PreferenceProposal {
  action: PreferenceAction
  title: string
  details: string[]
}

export type PreferenceProposalOutcome =
  | { kind: 'proposal'; proposal: PreferenceProposal }
  | { kind: 'message'; message: string }
  | { kind: 'none' }

export interface PreferenceCalendar {
  id: string
  hash: string
  title: string
  config: unknown
  created_by: string
  permissions?: { canEdit?: string[] } | null
}

export interface PreferenceContext {
  currentTimezone: string | null
  calendar: PreferenceCalendar | null
  canEditCalendar: boolean
  now?: Date
}

export interface PreferenceApplyResult {
  message: string
  applied:
    | { type: 'set_timezone'; timezone: string }
    | { type: 'set_calendar_type'; calendarHash: string; anyWeek: boolean }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function configFingerprint(config: unknown): string {
  return createHash('sha256').update(JSON.stringify(config ?? null)).digest('base64url')
}

/** Canonical IANA zone name, or null. Rejects raw offsets such as "+02:00". */
export function normalizeTimezone(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 64) return null
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone
    return /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(resolved) ? resolved : null
  } catch {
    return null
  }
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/** Monday..Sunday (UTC) of the week containing `now` -- the same default the Edit Calendar switch uses. */
export function currentWeekRange(now: Date): { startDate: string; endDate: string } {
  const offset = (now.getUTCDay() + 6) % 7
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset))
  return { startDate: formatDate(start), endDate: formatDate(new Date(start.getTime() + 6 * 86_400_000)) }
}

function calendarLabel(calendar: PreferenceCalendar): string {
  return calendar.title ? `"${calendar.title}"` : 'this calendar'
}

/** Turn the model's extraction into a validated proposal (or a reason there is none). */
export function buildPreferenceProposal(
  extracted: Record<string, unknown>,
  context: PreferenceContext,
): PreferenceProposalOutcome {
  if (extracted.action === 'set_timezone') {
    const timezone = normalizeTimezone(extracted.timezone)
    if (!timezone) {
      return {
        kind: 'message',
        message: 'No changes made: I could not identify a valid timezone in that request. Name a city or an IANA timezone, for example "set my timezone to Europe/Berlin".',
      }
    }
    if (timezone === context.currentTimezone) {
      return { kind: 'message', message: `No changes needed: your account timezone is already ${timezone}.` }
    }
    return {
      kind: 'proposal',
      proposal: {
        action: { type: 'set_timezone', timezone, previousTimezone: context.currentTimezone },
        title: 'Change your account timezone',
        details: [
          `From: ${context.currentTimezone || 'not set'}`,
          `To: ${timezone}`,
          'This is the default timezone used across your calendars.',
        ],
      },
    }
  }

  if (extracted.action === 'set_calendar_type') {
    const calendar = context.calendar
    if (!calendar) {
      return { kind: 'message', message: 'No changes made: open the calendar you want to change, then ask again.' }
    }
    if (!context.canEditCalendar) {
      return {
        kind: 'message',
        message: `No changes made: only people with edit access to ${calendarLabel(calendar)} can change its type. Ask the calendar owner for edit access.`,
      }
    }
    if (extracted.calendarType !== 'any_week' && extracted.calendarType !== 'dates') {
      return { kind: 'message', message: 'No changes made: tell me whether this calendar should use Any Week or specific Dates.' }
    }
    const anyWeek = extracted.calendarType === 'any_week'
    if (anyWeek === isAnyWeekConfig(calendar.config)) {
      return { kind: 'message', message: `No changes needed: ${calendarLabel(calendar)} already uses ${anyWeek ? 'Any Week' : 'Dates'}.` }
    }
    const fingerprint = configFingerprint(calendar.config)

    if (anyWeek) {
      return {
        kind: 'proposal',
        proposal: {
          action: { type: 'set_calendar_type', calendarId: calendar.id, calendarHash: calendar.hash, anyWeek: true, configFingerprint: fingerprint },
          title: `Switch ${calendarLabel(calendar)} to Any Week`,
          details: [
            'Change: Dates -> Any Week (general weekly availability, no specific dates)',
            'Participant availability stays visible: a time marked in any week becomes available on that weekday and time every week.',
          ],
        },
      }
    }

    const requestedStart = parseCalendarDate(extracted.startDate) ? extracted.startDate as string : null
    const requestedEnd = parseCalendarDate(extracted.endDate) ? extracted.endDate as string : null
    const usedDefault = !requestedStart || !requestedEnd
    const range = usedDefault
      ? currentWeekRange(context.now ?? new Date())
      : { startDate: requestedStart, endDate: requestedEnd }
    const rangeError = getDatesRangeError({ customStartDate: range.startDate, customEndDate: range.endDate })
    if (rangeError) return { kind: 'message', message: `No changes made: ${rangeError}.` }

    return {
      kind: 'proposal',
      proposal: {
        action: {
          type: 'set_calendar_type',
          calendarId: calendar.id,
          calendarHash: calendar.hash,
          anyWeek: false,
          startDate: range.startDate,
          endDate: range.endDate,
          configFingerprint: fingerprint,
        },
        title: `Switch ${calendarLabel(calendar)} to Dates`,
        details: [
          `Change: Any Week -> Dates, ${range.startDate} to ${range.endDate}`,
          'Weekly availability is repeated on every matching weekday in this range; nothing outside the range is kept.',
          ...(usedDefault ? ['The range defaults to the current week. Ask again with a range (for example "for the next 4 weeks") to use a different one.'] : []),
        ],
      },
    }
  }

  return { kind: 'none' }
}

export function parsePreferenceAction(value: unknown): PreferenceAction | null {
  if (!isRecord(value)) return null
  if (value.type === 'set_timezone') {
    const timezone = normalizeTimezone(value.timezone)
    const previous = value.previousTimezone
    if (!timezone || (previous !== null && typeof previous !== 'string')) return null
    return { type: 'set_timezone', timezone, previousTimezone: previous }
  }
  if (value.type === 'set_calendar_type') {
    const { calendarId, calendarHash, anyWeek, startDate, endDate, configFingerprint: fingerprint } = value
    if (typeof calendarId !== 'string' || typeof calendarHash !== 'string' || typeof anyWeek !== 'boolean' || typeof fingerprint !== 'string') return null
    if (!anyWeek && (typeof startDate !== 'string' || typeof endDate !== 'string')) return null
    return {
      type: 'set_calendar_type',
      calendarId,
      calendarHash,
      anyWeek,
      configFingerprint: fingerprint,
      ...(anyWeek ? {} : { startDate: startDate as string, endDate: endDate as string }),
    }
  }
  return null
}

function staleProposal(message: string): ApplicationError {
  return new ApplicationError(`${message} Nothing was changed; ask again if you still want this change.`, 409, 'PROPOSAL_STALE')
}

export async function applyPreferenceAction(req: AuthenticatedRequest, action: PreferenceAction): Promise<PreferenceApplyResult> {
  if (action.type === 'set_timezone') {
    const { data: profile, error } = await supabaseAdmin
      .from('users')
      .select('timezone')
      .eq('id', req.userId!)
      .single()
    if (error || !profile) throw new ApplicationError('Your profile could not be loaded. Nothing was changed.', 500, 'PROFILE_LOAD_FAILED')
    const currentTimezone = typeof profile.timezone === 'string' ? profile.timezone : null
    if (currentTimezone !== action.previousTimezone) {
      throw staleProposal(`Your timezone changed since this was proposed (it is now ${currentTimezone || 'not set'}).`)
    }
    const { error: updateError } = await supabaseAdmin
      .from('users')
      .update({ timezone: action.timezone, updated_at: new Date().toISOString() })
      .eq('id', req.userId!)
    if (updateError) throw new ApplicationError('Your timezone could not be saved. Nothing was changed.', 500, 'PROFILE_UPDATE_FAILED')
    return {
      message: `Your account timezone is now ${action.timezone}.`,
      applied: { type: 'set_timezone', timezone: action.timezone },
    }
  }

  const { data: calendar, error } = await supabaseAdmin
    .from('calendars')
    .select('id, hash, title, config, created_by, permissions')
    .eq('id', action.calendarId)
    .maybeSingle()
  if (error) throw new ApplicationError('The calendar could not be loaded. Nothing was changed.', 500, 'CALENDAR_LOAD_FAILED')
  if (!calendar || calendar.hash !== action.calendarHash) throw new ApplicationError('Calendar not found. Nothing was changed.', 404, 'NOT_FOUND')

  const { canEdit } = await hasCalendarEditPermissionAsync(calendar, req)
  if (!canEdit) {
    throw new ApplicationError('You no longer have edit access to this calendar. Nothing was changed.', 403, 'FORBIDDEN')
  }
  if (configFingerprint(calendar.config) !== action.configFingerprint) {
    throw staleProposal('The calendar settings changed since this was proposed.')
  }

  const currentConfig = isRecord(calendar.config) ? calendar.config : {}
  const nextConfig: Record<string, unknown> = { ...currentConfig, hideDateNumbers: action.anyWeek }
  delete nextConfig.archived
  if (!action.anyWeek) {
    nextConfig.customStartDate = action.startDate
    nextConfig.customEndDate = action.endDate
  }
  const changes = currentConfig.archived === true ? { archived_at: null, listing_expires_at: null } : {}

  const result = await changeCalendarSlotFormat({
    calendarId: calendar.id,
    expectedConfig: calendar.config ?? null,
    config: nextConfig,
    changes,
  })

  const participants = result.availability.length
  const label = calendar.title ? `"${calendar.title}"` : 'The calendar'
  const participantText = `${participants} participant${participants === 1 ? '' : 's'}`
  return {
    message: action.anyWeek
      ? `${label} now uses Any Week. Availability for ${participantText} was converted to weekly times.`
      : `${label} now uses Dates from ${action.startDate} to ${action.endDate}. Availability for ${participantText} was repeated within that range.`,
    applied: { type: 'set_calendar_type', calendarHash: calendar.hash, anyWeek: action.anyWeek },
  }
}
