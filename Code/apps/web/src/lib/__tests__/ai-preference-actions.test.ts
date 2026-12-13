import { describe, expect, it } from 'vitest'
import { getCalendarHashFromPath, shouldTryPreferenceAction } from '../ai-preference-actions'

describe('shouldTryPreferenceAction', () => {
  it('routes calendar type changes only from an existing calendar', () => {
    expect(shouldTryPreferenceAction('update calendar type to any week', '/calendar/abc1234567')).toBe(true)
    expect(shouldTryPreferenceAction('switch this to specific dates', '/calendar/abc1234567')).toBe(true)
    expect(shouldTryPreferenceAction('update calendar type to any week', '/calendar')).toBe(false)
    expect(shouldTryPreferenceAction('update calendar type to any week', '/settings')).toBe(false)
  })

  it('routes account timezone changes except where the page assistant owns timezones', () => {
    expect(shouldTryPreferenceAction('set my timezone to Tallinn', '/settings')).toBe(true)
    expect(shouldTryPreferenceAction('change time zone to UTC', '/calendar/abc1234567')).toBe(true)
    expect(shouldTryPreferenceAction('set the timezone to Berlin', '/time-management')).toBe(false)
    expect(shouldTryPreferenceAction('set the timezone to Berlin', '/calendar')).toBe(false)
  })

  it('leaves questions and unrelated requests to the normal assistant', () => {
    expect(shouldTryPreferenceAction('what timezone am I in?', '/settings')).toBe(false)
    expect(shouldTryPreferenceAction('mark me available on Monday', '/calendar/abc1234567')).toBe(false)
  })

  it('extracts the hash only from existing calendar routes', () => {
    expect(getCalendarHashFromPath('/calendar/abc1234567')).toBe('abc1234567')
    expect(getCalendarHashFromPath('/calendar')).toBeNull()
    expect(getCalendarHashFromPath('/calendar/abc/extra')).toBeNull()
  })
})
