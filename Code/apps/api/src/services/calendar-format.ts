import { supabaseAdmin } from '../supabaseClient.js'
import { ApplicationError, ValidationError } from '../middleware/error-handler.js'

// Calendar type changes (Any Week <-> Dates) run in one database transaction via
// change_calendar_slot_format (migration 050), which also converts every
// participant's availability. Availability writers tag rows with the format they
// observed (`slot_format`) so a write computed before a type change is rejected
// (SQLSTATE CM409) instead of overwriting converted availability.

export const MAX_AVAILABILITY_CONVERSION_DAYS = 730
export const SLOT_FORMAT_CONFLICT_CODE = 'CM409'
export const CALENDAR_FORMAT_CHANGED_MESSAGE = 'This calendar was switched between Any Week and Dates while you were editing. Reload the calendar and try again.'

export type SlotFormat = 'dated' | 'weekly'

export interface ConvertedAvailability {
  username: string
  time_slots: string[]
}

export interface CalendarFormatChangeResult {
  calendar: Record<string, unknown>
  availability: ConvertedAvailability[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isAnyWeekConfig(config: unknown): boolean {
  return isRecord(config) && config.hideDateNumbers === true
}

export function slotFormatForConfig(config: unknown): SlotFormat {
  return isAnyWeekConfig(config) ? 'weekly' : 'dated'
}

export function isSlotFormatConflict(error: { code?: string } | null | undefined): boolean {
  return error?.code === SLOT_FORMAT_CONFLICT_CODE
}

export function parseCalendarDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null
  return date
}

/** Returns an error message when the config cannot receive Any Week availability as dates. */
export function getDatesRangeError(config: Record<string, unknown>): string | null {
  const startDate = parseCalendarDate(config.customStartDate)
  const endDate = parseCalendarDate(config.customEndDate)
  const dayCount = startDate && endDate
    ? Math.floor((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1
    : 0
  if (!startDate || !endDate || startDate > endDate || dayCount > MAX_AVAILABILITY_CONVERSION_DAYS) {
    return `Switching from Any Week requires a valid date range of at most ${MAX_AVAILABILITY_CONVERSION_DAYS} days`
  }
  return null
}

function isConvertedAvailabilityList(value: unknown): value is ConvertedAvailability[] {
  return Array.isArray(value) && value.every(item =>
    isRecord(item)
    && typeof item.username === 'string'
    && Array.isArray(item.time_slots)
    && item.time_slots.every((slot: unknown) => typeof slot === 'string'))
}

/**
 * Atomically switch a calendar between Any Week and Dates. `expectedConfig` is
 * the config the caller based its decision on; a mismatch raises 409.
 * `changes` may include title, visibility, archived_at and listing_expires_at.
 */
export async function changeCalendarSlotFormat(params: {
  calendarId: string
  expectedConfig: unknown
  config: Record<string, unknown>
  changes?: Record<string, unknown>
}): Promise<CalendarFormatChangeResult> {
  const { data, error } = await supabaseAdmin.rpc('change_calendar_slot_format', {
    p_calendar_id: params.calendarId,
    p_expected_config: params.expectedConfig ?? null,
    p_config: params.config,
    p_changes: params.changes ?? {},
  })

  if (error) {
    if (isSlotFormatConflict(error)) {
      throw new ApplicationError('Calendar settings changed since this was prepared. Reload the calendar and try again.', 409, 'CALENDAR_CHANGED')
    }
    if (error.code === '22023') throw new ValidationError(error.message)
    if (error.code === 'P0002') throw new ApplicationError('Calendar not found', 404, 'NOT_FOUND')
    console.error('Calendar type change failed:', error.code)
    throw new ApplicationError('The calendar type could not be changed. Nothing was saved.', 500, 'CALENDAR_FORMAT_CHANGE_FAILED')
  }

  if (!isRecord(data) || !isRecord(data.calendar) || !isConvertedAvailabilityList(data.availability)) {
    throw new ApplicationError('The calendar type change returned an unexpected result.', 500, 'CALENDAR_FORMAT_CHANGE_FAILED')
  }
  return { calendar: data.calendar, availability: data.availability }
}
